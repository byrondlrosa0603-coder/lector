#include <Arduino.h>
#include <Adafruit_Fingerprint.h>
#include <ArduinoJson.h>
#include <ESP32Servo.h>
#include <Preferences.h>
#include <WebServer.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <sys/time.h>
#include <time.h>
#include <esp_random.h>
#include <mbedtls/gcm.h>
#include <mbedtls/sha256.h>
#include <memory>
#include "MonitorSerie.h"
#include "PaginaMonitor.h"

static MonitorSerie monitorSerie;

// Configuración del lector. Guarda tu copia configurada fuera del repositorio.
//constexpr char WIFI_SSID[] = "INFINITUM63BA";
//constexpr char WIFI_PASSWORD[] = "ZYV9fMyW3P";
constexpr char WIFI_SSID[] = "INFINITUM63BA";
constexpr char WIFI_PASSWORD[] = "ZYV9fMyW3P";
constexpr char ID_LECTOR[] = "lector-01";
constexpr char CLAVE_LECTOR[] = "d79aea4b37a94cd8bea5883ecaf04ec5d916f5e164bd46d699b653177648f6d5";
constexpr int PIN_RX_AS608 = 16;
constexpr int PIN_TX_AS608 = 17;
constexpr unsigned long BAUD_AS608 = 57600;
constexpr int PIN_LED_VERDE = 18;
constexpr int PIN_LED_ROJO = 19;
constexpr uint32_t DURACION_LED_MS = 1500;
constexpr int PIN_RGB_ROJO = 21;
constexpr int PIN_RGB_VERDE = 22;
constexpr int PIN_RGB_AZUL = 23;
constexpr bool RGB_ANODO_COMUN = false; // true si la pata común está conectada a 3V3.
constexpr int PIN_SERVO_PUERTA = 4;
constexpr int PIN_SENSOR_PUERTA = 34; // Requiere una resistencia externa a 3V3.
constexpr int NIVEL_PUERTA_CERRADA = LOW; // Cambia a HIGH si el contacto se abre al acercar el imán.

// HTTPS del proyecto. La autenticación privada usa la clave individual del lector.
constexpr char URL_ASISTENCIA[] = "https://yoimzmmxvttomyeixjmn.supabase.co/functions/v1/registrar-asistencia";
constexpr char API_PUBLICA[] = "sb_publishable_V4GOMrFOAC9xVELTizPVYA_nrDC73bQ";
// Completa el token solo en tu copia local. Deja el token vacío para desactivar la telemetría.
constexpr char URL_THINGSBOARD[] = "https://thingsboard.cloud";
constexpr char TOKEN_THINGSBOARD[] = "6iW8wvAodu1s8w9URWRW";

// Raices de confianza incluidas en el nucleo Arduino-ESP32.
extern const uint8_t certificadosIntegradosInicio[] asm("_binary_x509_crt_bundle_start");
extern const uint8_t certificadosIntegradosFin[] asm("_binary_x509_crt_bundle_end");

void configurarTls(WiFiClientSecure& tls) {
  const size_t tamanoBundle = reinterpret_cast<uintptr_t>(certificadosIntegradosFin) -
                              reinterpret_cast<uintptr_t>(certificadosIntegradosInicio);
  tls.setCACertBundle(certificadosIntegradosInicio, tamanoBundle);
  tls.setHandshakeTimeout(5);
}

// Encapsula el UART. Las futuras acciones del ESP32 pueden reutilizar este sensor.
class SensorHuellas {
public:
  static constexpr size_t TAMANO_MAXIMO = 2048;
  static constexpr int SIN_ESPACIO = -1;
  static constexpr int POSICIONES_DESCONOCIDAS = -2;
  enum class Ocupacion { Libre, Ocupada, Desconocida };
  explicit SensorHuellas(WebServer& web) : servidor(web) {}

private:
  WebServer& servidor;
  Adafruit_Fingerprint sensor{&Serial2};
  static constexpr uint8_t LEER_INDICE = 0x1F;
  static constexpr uint8_t CARGAR_TEMPORAL = 0x09;
  static constexpr uint8_t COMPARAR_BUFFERS = 0x03;
  const char* paso = "preparando";

  struct Paquete {
    uint8_t tipo;
    uint16_t tamano;
    uint8_t datos[256];
  };

  bool hayTiempo(uint32_t plazo) {
    return static_cast<int32_t>(plazo - millis()) > 0;
  }

  void descartarEntrada() {
    while (Serial2.available()) Serial2.read();
  }

  bool recibir(uint8_t* salida, size_t cantidad, uint32_t plazo) {
    for (size_t i = 0; i < cantidad;) {
      if (!hayTiempo(plazo)) return false;
      const int byte = Serial2.read();
      if (byte < 0) delay(1);
      else salida[i++] = static_cast<uint8_t>(byte);
    }
    return true;
  }

  bool recibirPaquete(Paquete& paquete, uint32_t plazo) {
    uint8_t encabezado[9];
    if (!recibir(encabezado, sizeof(encabezado), plazo) ||
        encabezado[0] != 0xEF || encabezado[1] != 0x01) return false;

    uint32_t direccion = 0;
    for (int i = 2; i < 6; i++) direccion = (direccion << 8) | encabezado[i];
    if (direccion != sensor.device_addr && direccion != 0xFFFFFFFFUL) return false;

    const uint16_t longitud = (encabezado[7] << 8) | encabezado[8];
    if (longitud < 2 || longitud > sizeof(paquete.datos) + 2) return false;
    paquete.tipo = encabezado[6];
    paquete.tamano = longitud - 2;

    uint8_t checksum[2];
    if (!recibir(paquete.datos, paquete.tamano, plazo) || !recibir(checksum, sizeof(checksum), plazo)) return false;
    uint16_t suma = paquete.tipo + encabezado[7] + encabezado[8];
    for (uint16_t i = 0; i < paquete.tamano; i++) suma += paquete.datos[i];
    return suma == ((checksum[0] << 8) | checksum[1]);
  }

  bool recibirAcuse(Paquete& acuse, uint32_t plazo) {
    return recibirPaquete(acuse, plazo) && acuse.tipo == FINGERPRINT_ACKPACKET && acuse.tamano >= 1;
  }

  bool enviarComando(uint8_t* comando, uint8_t tamano, Paquete& acuse, uint32_t plazo) {
    descartarEntrada();
    Adafruit_Fingerprint_Packet paquete(FINGERPRINT_COMMANDPACKET, tamano, comando);
    sensor.writeStructuredPacket(paquete);
    return recibirAcuse(acuse, plazo);
  }

  bool comandoConAcuse(uint8_t codigo, uint8_t parametro, Paquete& acuse, uint32_t plazo) {
    uint8_t comando[] = {codigo, parametro};
    return enviarComando(comando, sizeof(comando), acuse, plazo) && acuse.datos[0] == FINGERPRINT_OK;
  }

  bool enviarPaqueteDatos(uint8_t tipo, const uint8_t* datos, size_t tamano) {
    const uint32_t direccion = sensor.device_addr;
    const uint16_t longitud = tamano + 2;
    const uint8_t encabezado[] = {0xEF, 0x01, uint8_t(direccion >> 24), uint8_t(direccion >> 16),
                                uint8_t(direccion >> 8), uint8_t(direccion), tipo,
                                uint8_t(longitud >> 8), uint8_t(longitud)};
    uint16_t suma = tipo + encabezado[7] + encabezado[8];
    for (size_t i = 0; i < tamano; i++) suma += datos[i];
    const uint8_t checksum[] = {uint8_t(suma >> 8), uint8_t(suma)};
    return Serial2.write(encabezado, sizeof(encabezado)) == sizeof(encabezado) &&
           Serial2.write(datos, tamano) == tamano &&
           Serial2.write(checksum, sizeof(checksum)) == sizeof(checksum);
  }

  bool leerIndice(uint8_t pagina, Paquete& indice) {
    return comandoConAcuse(LEER_INDICE, pagina, indice, millis() + 1000) && indice.tamano == 33;
  }

  bool ocupadaEnIndice(const Paquete& indice, uint16_t posicion) {
    const uint16_t bit = posicion % 256;
    return (indice.datos[1 + bit / 8] & (1U << (bit % 8))) != 0;
  }

  // Algunos módulos reservan 0x1F. En esos casos comparamos las posiciones
  // legibles con el conteo del lector antes de confiar en una posición libre.
  int escanearPosiciones(uint32_t plazo, int excluir, int objetivo = -1, Ocupacion* ocupacion = nullptr) {
    descartarEntrada();
    if (sensor.getTemplateCount() != FINGERPRINT_OK) return POSICIONES_DESCONOCIDAS;
    int libre = SIN_ESPACIO;
    unsigned int legibles = 0;
    Ocupacion resultado = Ocupacion::Desconocida;
    for (uint32_t posicion = 0; posicion < sensor.capacity; posicion++) {
      if (!hayTiempo(plazo)) return POSICIONES_DESCONOCIDAS;
      servidor.handleClient();
      const uint8_t codigo = sensor.loadModel(posicion);
      if (codigo == FINGERPRINT_OK) {
        legibles++;
        if (static_cast<int>(posicion) == objetivo) resultado = Ocupacion::Ocupada;
      } else if (codigo == FINGERPRINT_DBRANGEFAIL) {
        if (posicion != 0 && static_cast<int>(posicion) != excluir && libre == SIN_ESPACIO) libre = posicion;
        if (static_cast<int>(posicion) == objetivo) resultado = Ocupacion::Libre;
      } else if (!(posicion == 0 && codigo == FINGERPRINT_BADLOCATION)) {
        monitorSerie.printf("LoadChar devolvió 0x%02x en posición %lu.\n",
                      static_cast<unsigned>(codigo), static_cast<unsigned long>(posicion));
        return POSICIONES_DESCONOCIDAS;
      }
    }
    if (legibles != sensor.templateCount) return POSICIONES_DESCONOCIDAS;
    if (ocupacion) *ocupacion = resultado;
    return libre;
  }

  bool esperarDedo(bool presente, uint32_t plazo) {
    while (hayTiempo(plazo)) {
      servidor.handleClient();
      const uint8_t codigo = sensor.getImage();
      if (presente && codigo == FINGERPRINT_OK) return true;
      if (!presente && codigo == FINGERPRINT_NOFINGER) return true;
      if (codigo != FINGERPRINT_OK && codigo != FINGERPRINT_NOFINGER && codigo != FINGERPRINT_IMAGEFAIL) return false;
      delay(100);
    }
    return false;
  }

  bool exportarPlantilla(uint8_t* plantilla, size_t& tamano, uint8_t buffer = 1) {
    tamano = 0;
    const uint32_t plazo = millis() + 4500;
    Paquete paquete;
    // UpChar devuelve primero un ACK y después los bloques de datos.
    if (!comandoConAcuse(FINGERPRINT_UPLOAD, buffer, paquete, plazo)) return false;
    while (recibirPaquete(paquete, plazo)) {
      if ((paquete.tipo != FINGERPRINT_DATAPACKET && paquete.tipo != FINGERPRINT_ENDDATAPACKET) ||
          tamano + paquete.tamano > TAMANO_MAXIMO) return false;
      memcpy(plantilla + tamano, paquete.datos, paquete.tamano);
      tamano += paquete.tamano;
      if (paquete.tipo == FINGERPRINT_ENDDATAPACKET) return tamano >= 128;
    }
    return false;
  }

public:
  void iniciar(int pinRx, int pinTx, unsigned long baudios) {
    Serial2.setRxBufferSize(4096);
    Serial2.begin(baudios, SERIAL_8N1, pinRx, pinTx);
  }

  bool disponible() {
    descartarEntrada();
    return sensor.verifyPassword() && sensor.getParameters() == FINGERPRINT_OK && sensor.capacity > 1;
  }

  int buscarPosicionLibre(uint32_t plazo, int excluir) {
    paso = "preparando";
    Paquete indice;
    for (uint32_t base = 0; base < sensor.capacity; base += 256) {
      if (!hayTiempo(plazo)) return POSICIONES_DESCONOCIDAS;
      if (!leerIndice(base / 256, indice)) {
        monitorSerie.println("Índice AS608 no disponible. Comprobando posiciones mediante LoadChar.");
        return escanearPosiciones(plazo, excluir);
      }
      const uint32_t fin = min(base + 256, static_cast<uint32_t>(sensor.capacity));
      for (uint32_t posicion = base; posicion < fin; posicion++) {
        if (posicion == 0 || static_cast<int>(posicion) == excluir || ocupadaEnIndice(indice, posicion)) continue;
        // Comprueba la posición con el lector antes de escribir.
        if (sensor.loadModel(posicion) == FINGERPRINT_DBRANGEFAIL) return posicion;
        return escanearPosiciones(plazo, excluir);
      }
    }
    return SIN_ESPACIO;
  }

  Ocupacion consultarPosicion(uint16_t posicion) {
    if (posicion >= sensor.capacity) return Ocupacion::Desconocida;
    Paquete indice;
    if (leerIndice(posicion / 256, indice)) {
      return ocupadaEnIndice(indice, posicion) ? Ocupacion::Ocupada : Ocupacion::Libre;
    }
    Ocupacion estado = Ocupacion::Desconocida;
    escanearPosiciones(millis() + 35000, -1, posicion, &estado);
    return estado;
  }

  const char* capturar(uint32_t plazo, uint8_t* plantilla, size_t& tamano, int coincidenciaPermitida) {
    paso = "primer_dedo";
    monitorSerie.println("Coloca el dedo en el AS608.");
    if (!esperarDedo(true, plazo) || sensor.image2Tz(1) != FINGERPRINT_OK) return "captura_fallida";
    const uint8_t busqueda = sensor.fingerSearch(1);
    if (busqueda == FINGERPRINT_OK) {
      if (sensor.fingerID != coincidenciaPermitida) return "huella_duplicada";
    } else if (busqueda != FINGERPRINT_NOTFOUND && busqueda != FINGERPRINT_NOMATCH) {
      return "lector_no_disponible";
    }

    paso = "retirar";
    monitorSerie.println("Retira el dedo.");
    if (!esperarDedo(false, plazo)) return "captura_fallida";
    paso = "segundo_dedo";
    monitorSerie.println("Coloca otra vez el mismo dedo.");
    if (!esperarDedo(true, plazo) || sensor.image2Tz(2) != FINGERPRINT_OK ||
        sensor.createModel() != FINGERPRINT_OK || !hayTiempo(plazo)) return "captura_fallida";
    paso = "procesando";
    if (!exportarPlantilla(plantilla, tamano)) return "plantilla_no_exportable";
    return nullptr;
  }

  bool guardar(uint16_t posicion) {
    return sensor.storeModel(posicion) == FINGERPRINT_OK;
  }

  uint8_t detectarDedo() { return sensor.getImage(); }

  uint8_t prepararComparacion() { return sensor.image2Tz(1); }

  bool cargarPlantillaTemporal(uint8_t* plantilla, size_t tamano, size_t& recibido) {
    const size_t bloque = sensor.packet_len;
    if (bloque != 32 && bloque != 64 && bloque != 128 && bloque != 256) return false;
    Paquete acuse;
    if (!comandoConAcuse(CARGAR_TEMPORAL, 2, acuse, millis() + 1000)) return false;
    for (size_t envio = 0; envio < tamano;) {
      const size_t cantidad = min(bloque, tamano - envio);
      const uint8_t tipo = envio + cantidad == tamano ? FINGERPRINT_ENDDATAPACKET : FINGERPRINT_DATAPACKET;
      if (!enviarPaqueteDatos(tipo, plantilla + envio, cantidad)) return false;
      envio += cantidad;
    }
    Serial2.flush(true);
    delay(100);
    // Algunas variantes responden con un segundo ACK. La lectura posterior confirma la carga.
    if (Serial2.available() &&
        (!recibirAcuse(acuse, millis() + 1000) || acuse.datos[0] != FINGERPRINT_OK)) return false;
    return exportarPlantilla(plantilla, recibido, 2);
  }

  uint8_t compararPlantillaTemporal(uint16_t& puntaje) {
    uint8_t comando[] = {COMPARAR_BUFFERS};
    Paquete acuse;
    if (!enviarComando(comando, sizeof(comando), acuse, millis() + 3000)) return FINGERPRINT_PACKETRECIEVEERR;
    if (acuse.datos[0] != FINGERPRINT_OK) return acuse.datos[0];
    if (acuse.tamano < 3) return FINGERPRINT_PACKETRECIEVEERR;
    puntaje = (uint16_t(acuse.datos[1]) << 8) | acuse.datos[2];
    return FINGERPRINT_OK;
  }

  bool leer(uint16_t posicion, uint8_t* plantilla, size_t& tamano) {
    return sensor.loadModel(posicion) == FINGERPRINT_OK && exportarPlantilla(plantilla, tamano);
  }

  bool borrar(uint16_t posicion) {
    return sensor.deleteModel(posicion) == FINGERPRINT_OK;
  }

  const char* indicacion() const { return paso; }
};

class ContactoPuerta {
  static constexpr uint32_t ESTABILIDAD_MS = 50;

  int lecturaAnterior = HIGH;
  uint32_t ultimoCambio = 0;
  bool estable = false;
  bool cerrada = false;

public:
  void iniciar() {
    pinMode(PIN_SENSOR_PUERTA, INPUT);
    lecturaAnterior = digitalRead(PIN_SENSOR_PUERTA);
    ultimoCambio = millis();
  }

  void atender() {
    const int lectura = digitalRead(PIN_SENSOR_PUERTA);
    const uint32_t ahora = millis();
    if (lectura != lecturaAnterior) {
      lecturaAnterior = lectura;
      ultimoCambio = ahora;
      return;
    }
    if (ahora - ultimoCambio < ESTABILIDAD_MS) return;
    const bool estaCerrada = lectura == NIVEL_PUERTA_CERRADA;
    if (!estable || cerrada != estaCerrada) {
      estable = true;
      cerrada = estaCerrada;
      monitorSerie.printf("Sensor de puerta: %s.\n", estado());
    }
  }

  const char* estado() const {
    if (!estable) return "desconocida";
    return cerrada ? "cerrada" : "abierta";
  }
};

class PuertaServo {
  enum class Estado { Cerrada, Abriendo, Abierta, Cerrando };
  static constexpr int ANGULO_CERRADA = 0;
  static constexpr int ANGULO_ABIERTA = 120;
  static constexpr uint32_t PASO_MS = 20;
  static constexpr uint32_t ABIERTA_MS = 3000;

  Servo servo;
  Estado estado = Estado::Cerrada;
  int angulo = ANGULO_CERRADA;
  uint32_t ultimoCambio = 0;

public:
  void iniciar() {
    servo.setPeriodHertz(50);
    servo.attach(PIN_SERVO_PUERTA, 1000, 2000);
    if (servo.attached()) {
      servo.write(ANGULO_CERRADA);
    } else {
      monitorSerie.println("No se pudo configurar el servo de la puerta.");
    }
  }

  void abrir() {
    if (!servo.attached() || estado != Estado::Cerrada) return;
    estado = Estado::Abriendo;
    ultimoCambio = millis();
  }

  bool aperturaActiva() const {
    return estado == Estado::Abierta || estado == Estado::Cerrando;
  }

  bool atender() {
    if (estado == Estado::Cerrada) return false;
    const uint32_t ahora = millis();
    if (estado == Estado::Abierta) {
      if (ahora - ultimoCambio < ABIERTA_MS) return true;
      estado = Estado::Cerrando;
    } else if (ahora - ultimoCambio < PASO_MS) {
      return true;
    }

    ultimoCambio = ahora;
    if (estado == Estado::Abriendo) {
      servo.write(++angulo);
      if (angulo == ANGULO_ABIERTA) {
        estado = Estado::Abierta;
        monitorSerie.println("Servo abierto: 120 grados.");
      }
    } else {
      servo.write(--angulo);
      if (angulo == ANGULO_CERRADA) {
        estado = Estado::Cerrada;
        monitorSerie.println("Servo cerrado: 0 grados.");
      }
    }
    return estado != Estado::Cerrada;
  }
};

class TelemetriaThingsBoard {
  struct Lectura {
    const char* estadoPuerta;
    char modo;
    bool huellaAceptada;
    uint64_t instanteMs;
  };
  static constexpr size_t CAPACIDAD = 16;
  static constexpr uint32_t INTERVALO_LECTURA_MS = 60000;
  static constexpr uint32_t INTERVALO_ENVIO_MS = 1000;
  static constexpr uint32_t INTERVALO_REINTENTO_MS = 15000;
  static constexpr int SIN_INTENTOS = INT32_MIN;

  String url;
  Lectura pendientes[CAPACIDAD]{};
  size_t primera = 0, cantidad = 0;
  const char* ultimaPuerta = nullptr;
  char ultimoModo = '\0';
  uint32_t ultimaLectura = 0, ultimoEnvio = 0;
  int ultimoCodigo = SIN_INTENTOS;

  void quitarPrimera() {
    primera = (primera + 1) % CAPACIDAD;
    --cantidad;
  }

  int enviar(const Lectura& lectura) {
    const char modo[] = {lectura.modo, '\0'};
    JsonDocument datos;
    datos["ts"] = lectura.instanteMs;
    JsonObject valores = datos["values"].to<JsonObject>();
    valores["estado_puerta"] = lectura.estadoPuerta;
    valores["modo"] = modo;
    if (lectura.huellaAceptada) valores["huella_aceptada"] = true;
    String cuerpo;
    if (datos.overflowed() || serializeJson(datos, cuerpo) != measureJson(datos)) return 0;

    WiFiClientSecure tls;
    configurarTls(tls);
    HTTPClient http;
    http.setConnectTimeout(2000);
    http.setTimeout(2500);
    http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
    if (!http.begin(tls, url)) return 0;
    http.addHeader("Content-Type", "application/json");
    const int codigo = http.POST(cuerpo);
    http.end();
    return codigo;
  }

public:
  void iniciar() {
    if (!TOKEN_THINGSBOARD[0]) return;
    if (strncmp(URL_THINGSBOARD, "https://", 8) != 0 || !URL_THINGSBOARD[8]) {
      monitorSerie.println("ThingsBoard requiere una URL HTTPS.");
      return;
    }
    url = URL_THINGSBOARD;
    if (url.endsWith("/")) url.remove(url.length() - 1);
    url += "/api/v1/";
    url += TOKEN_THINGSBOARD;
    url += "/telemetry";
  }

  void registrar(const char* estadoPuerta, char modo, bool huellaAceptada) {
    if (!url.length()) return;
    const uint32_t ahora = millis();
    if (!huellaAceptada && ultimaPuerta && strcmp(ultimaPuerta, estadoPuerta) == 0 && ultimoModo == modo &&
        ahora - ultimaLectura < INTERVALO_LECTURA_MS) return;
    timeval reloj{};
    if (gettimeofday(&reloj, nullptr) != 0 || reloj.tv_sec < 1700000000) return;
    const uint64_t instanteMs = uint64_t(reloj.tv_sec) * 1000 + reloj.tv_usec / 1000;
    // Conserva las lecturas más recientes si la cola se llena durante una desconexión.
    if (cantidad == CAPACIDAD) quitarPrimera();
    pendientes[(primera + cantidad) % CAPACIDAD] = {estadoPuerta, modo, huellaAceptada, instanteMs};
    ++cantidad;
    ultimaPuerta = estadoPuerta;
    ultimoModo = modo;
    ultimaLectura = ahora;
  }

  void atender() {
    if (!cantidad || WiFi.status() != WL_CONNECTED) return;
    const uint32_t intervalo = ultimoCodigo == 200 ? INTERVALO_ENVIO_MS : INTERVALO_REINTENTO_MS;
    if (ultimoCodigo != SIN_INTENTOS && millis() - ultimoEnvio < intervalo) return;
    const int codigo = enviar(pendientes[primera]);
    ultimoEnvio = millis();
    if (codigo != ultimoCodigo) {
      if (codigo == 200) monitorSerie.println("ThingsBoard: telemetría recibida.");
      else monitorSerie.printf("ThingsBoard: envío pendiente (código %d).\n", codigo);
      ultimoCodigo = codigo;
    }
    if (codigo == 200) quitarPrimera();
  }
};

class RegistroWifi {
  enum class Fase { Libre, Programada, Capturando, Recuperar, Resultado, Cerrar };
  enum class Operacion { Registrar, Reemplazar, Borrar };
  enum class Verificacion { Coincide, Libre, Desconocida };
  enum class Modo : char { Huella = 'A', Asistencia = 'B', Servicios = 'C' };
  struct Posicion {
    int numero = -1;
    uint8_t hash[32]{};
  };
  struct RegistroLocal {
    uint32_t version;
    uint16_t posicion;
    char id[37];
    uint8_t hash[32];
    uint8_t lector[32];
  };
  static constexpr char CLAVE_NVS[] = "pendiente";
  static constexpr uint32_t REGISTRO_CAPTURA = 1;
  static constexpr uint32_t REGISTRO_BORRADO = 2;

  WebServer servidor{80};
  String accesoMonitor;
  SensorHuellas sensor;
  PuertaServo puerta;
  ContactoPuerta contactoPuerta;
  TelemetriaThingsBoard telemetria;
  Preferences memoria;
  RegistroLocal registro{};
  Fase fase = Fase::Libre;
  Fase faseAnterior = Fase::Libre;
  Operacion operacion = Operacion::Registrar;
  Posicion anterior, retiro;
  String idSolicitud, nonce, resultado;
  uint32_t venceNonce = 0, plazo = 0, siguienteVerificacion = 0;
  bool listo = false, ipMostrada = false, confirmada = false;
  bool errorCapturaIndicado = false;
  int ledActivo = -1;
  uint32_t inicioLed = 0;
  const char* errorLocal = nullptr;
  uint8_t claveOrden[32], claveResultado[32], hashLector[32];
  uint8_t plantilla[SensorHuellas::TAMANO_MAXIMO];

  static constexpr uint8_t FILAS_TECLADO[] = {13, 12, 14, 27};
  static constexpr uint8_t COLUMNAS_TECLADO[] = {26, 25, 33, 32};
  static constexpr char MAPA_TECLADO[][5] = {"123A", "456B", "789C", "*0#D"};
  Modo modo = Modo::Huella;
  const char* tipoMarca = nullptr;
  const char* tipoFechaManual = nullptr;
  char digitosFechaManual[8]{};
  size_t cantidadDigitosFecha = 0;
  char fechaHoraManual[20]{};
  int32_t idServicioTeclado = 0;
  int32_t servicioSeleccionado = 0;
  bool exigirRetiro = false;
  uint32_t ultimoSondeo = 0, inicioEspera = 0, ultimoEnvio = 0;
  static constexpr uint8_t MAX_INTENTOS_ENVIO = 3;
  uint8_t intentosEnvio = 0;
  String cuerpoEnvio, idEnvio;
  bool teclaLiberada = true;
  char ultimaLectura = '\0';
  char teclaEstable = '\0';
  uint32_t cambioLectura = 0;

  void indicarResultado(bool correcto) {
    digitalWrite(PIN_LED_VERDE, LOW);
    digitalWrite(PIN_LED_ROJO, LOW);
    ledActivo = correcto ? PIN_LED_VERDE : PIN_LED_ROJO;
    digitalWrite(ledActivo, HIGH);
    inicioLed = millis();
  }

  void atenderLed() {
    if (ledActivo >= 0 && millis() - inicioLed >= DURACION_LED_MS) {
      digitalWrite(ledActivo, LOW);
      ledActivo = -1;
    }
  }

  void indicarModo() {
    const int encendido = RGB_ANODO_COMUN ? LOW : HIGH;
    const int apagado = RGB_ANODO_COMUN ? HIGH : LOW;
    digitalWrite(PIN_RGB_ROJO, modo == Modo::Servicios ? encendido : apagado);
    digitalWrite(PIN_RGB_VERDE, modo == Modo::Asistencia ? encendido : apagado);
    digitalWrite(PIN_RGB_AZUL, modo != Modo::Asistencia ? encendido : apagado);
  }

  const char* nombreModo() const {
    switch (modo) {
      case Modo::Huella: return "Registro huella";
      case Modo::Asistencia: return "Asistencia";
      case Modo::Servicios: return "Servicios";
    }
    return "";
  }

  void mostrarModo() {
    monitorSerie.printf("Modo: %s\n", nombreModo());
    if (modo == Modo::Asistencia) {
      monitorSerie.println("1 = entrada, 2 = salida, 3 = entrada manual, 4 = salida manual.");
    } else if (modo == Modo::Servicios) {
      monitorSerie.println("Escribe el ID del servicio y pulsa #. Pulsa * para borrar o cancelar.");
    }
  }

  void cancelarCaptura() {
    tipoMarca = nullptr;
    tipoFechaManual = nullptr;
    cantidadDigitosFecha = 0;
    fechaHoraManual[0] = '\0';
    idServicioTeclado = 0;
    servicioSeleccionado = 0;
  }

  bool conexionLista() {
    if (WiFi.status() != WL_CONNECTED || time(nullptr) < 1700000000) {
      monitorSerie.println("Espera la conexión Wi-Fi y la sincronización de la hora.");
      return false;
    }
    return true;
  }

  void prepararMarca(const char* tipo) {
    if (!conexionLista()) { cancelarCaptura(); return; }
    if (!sensor.disponible()) {
      cancelarCaptura();
      monitorSerie.println("El AS608 no responde.");
      return;
    }
    tipoMarca = tipo;
    inicioEspera = millis();
    monitorSerie.printf("Marcación de %s. %s\n", tipoMarca,
                  exigirRetiro ? "Retira el dedo y vuelve a colocarlo." : "Coloca el dedo.");
  }

  void aceptarDigitoFechaManual(char digito) {
    digitosFechaManual[cantidadDigitosFecha++] = digito;
    if (cantidadDigitosFecha < sizeof(digitosFechaManual)) return;
    const auto leerPar = [this](size_t indice) {
      return static_cast<unsigned>((digitosFechaManual[indice] - '0') * 10 +
                                    digitosFechaManual[indice + 1] - '0');
    };
    const unsigned dia = leerPar(0), mes = leerPar(2), hora = leerPar(4), minutos = leerPar(6);
    static constexpr uint8_t diasPorMes[] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    cantidadDigitosFecha = 0;
    if (mes < 1 || mes > 12 || dia < 1 || dia > diasPorMes[mes - 1] || hora > 23 || minutos > 59) {
      monitorSerie.println("Fecha u hora inválida. Escribe de nuevo DDMMHHMM para 2026, o pulsa * para cancelar.");
      return;
    }
    snprintf(fechaHoraManual, sizeof(fechaHoraManual), "2026-%02u-%02uT%02u:%02u:00", mes, dia, hora, minutos);
    monitorSerie.printf("Fecha de prueba: %02u/%02u/2026 %02u:%02u.\n", dia, mes, hora, minutos);
    const char* tipo = tipoFechaManual;
    tipoFechaManual = nullptr;
    prepararMarca(tipo);
  }

  int consultarLectorSupabase(const String& cuerpo, JsonDocument& respuesta) {
    WiFiClientSecure tls;
    configurarTls(tls);
    HTTPClient http;
    http.setConnectTimeout(4000);
    http.setTimeout(5000);
    http.setFollowRedirects(HTTPC_DISABLE_FOLLOW_REDIRECTS);
    int codigo = 0;
    if (WiFi.status() == WL_CONNECTED && http.begin(tls, URL_ASISTENCIA)) {
      http.addHeader("Content-Type", "application/json");
      http.addHeader("apikey", API_PUBLICA);
      http.addHeader("x-device-id", ID_LECTOR);
      http.addHeader("x-device-key", CLAVE_LECTOR);
      codigo = http.POST(cuerpo);
      if (codigo > 0) {
        const DeserializationError fallo = deserializeJson(respuesta, http.getString());
        if (fallo) {
          respuesta.clear();
          monitorSerie.printf("Respuesta de Supabase no legible (HTTP %d): %s.\n", codigo, fallo.c_str());
        }
      } else {
        monitorSerie.printf("Error HTTPS %d: %s.\n", codigo, HTTPClient::errorToString(codigo).c_str());
        char detalle[160];
        if (tls.lastError(detalle, sizeof(detalle)) != 0) monitorSerie.printf("TLS: %.159s\n", detalle);
      }
      http.end();
    } else {
      monitorSerie.println(WiFi.status() == WL_CONNECTED
                     ? "No se pudo inicializar HTTPS para el lector."
                     : "El ESP32 perdió la conexión Wi-Fi antes del envío.");
    }
    return codigo;
  }

  void prepararConsumo() {
    if (idServicioTeclado <= 0) {
      indicarResultado(false);
      monitorSerie.println(idServicioTeclado < 0 ? "Pulsa * y escribe de nuevo el ID del servicio."
                                           : "Escribe un ID de servicio mayor que cero antes de pulsar #.");
      return;
    }
    if (!conexionLista()) { indicarResultado(false); return; }
    JsonDocument consulta, respuesta;
    consulta["accion"] = "consultar_servicio";
    consulta["id_servicio"] = idServicioTeclado;
    String json;
    serializeJson(consulta, json);
    const int codigo = consultarLectorSupabase(json, respuesta);
    const JsonVariantConst servicio = respuesta["servicio"];
    if (codigo != 200 || respuesta["ok"] != true || !servicio["id"].is<int32_t>() ||
        servicio["id"].as<int32_t>() != idServicioTeclado || !servicio["nombre"].is<const char*>()) {
      indicarResultado(false);
      monitorSerie.printf("No se pudo seleccionar el servicio %ld (HTTP %d): %s\n",
                    static_cast<long>(idServicioTeclado), codigo, respuesta["error"] | "Revisa la conexión y la Edge Function.");
      monitorSerie.println("Pulsa # para reintentar o * para borrar el ID.");
      return;
    }
    if (!sensor.disponible()) {
      indicarResultado(false);
      monitorSerie.println("El AS608 no responde. Pulsa # para reintentar.");
      return;
    }
    servicioSeleccionado = idServicioTeclado;
    idServicioTeclado = 0;
    inicioEspera = millis();
    monitorSerie.printf("Servicio #%ld: %s. %s\n", static_cast<long>(servicioSeleccionado), servicio["nombre"].as<const char*>(),
                  exigirRetiro ? "Retira el dedo y vuelve a colocarlo." : "Coloca el dedo para registrar el consumo.");
  }

  void mostrarConfirmacionAsistencia(JsonVariantConst marca) {
    const char* resultadoMarca = marca["resultado"] | "";
    const char* estado = marca["estado"] | "";
    const bool entrada = strcmp(tipoMarca, "entrada") == 0;
    const char* mensaje = "Asistencia guardada";
    if (strcmp(estado, "fuera_horario") == 0) {
      mensaje = entrada ? "Entrada fuera de horario" : "Salida fuera de horario";
    } else if (strcmp(estado, "duplicada") == 0) {
      mensaje = entrada ? "Entrada duplicada" : "Salida duplicada";
    } else if (strcmp(resultadoMarca, "retardo") == 0) {
      mensaje = "Entrada con retardo";
    } else if (strcmp(resultadoMarca, "salida_anticipada") == 0) {
      mensaje = "Salida anticipada";
    } else if (strcmp(resultadoMarca, "valida") == 0) {
      mensaje = entrada ? "Entrada correcta" : "Salida correcta";
    }
    monitorSerie.printf("%s%s. Folio %d.\n", fechaHoraManual[0] ? "Prueba manual: " : "",
                  mensaje, marca["id"].as<int>());
  }

  void terminarEnvio() {
    cancelarCaptura();
    cuerpoEnvio = "";
    idEnvio = "";
    mostrarModo();
  }

  void enviarSolicitudBiometrica() {
    const bool consumo = modo == Modo::Servicios;
    JsonDocument respuesta;
    const int codigo = consultarLectorSupabase(cuerpoEnvio, respuesta);
    const JsonVariantConst solicitud = respuesta["solicitud"];
    const bool envioConfirmado = codigo == 200 && respuesta["ok"] == true && (solicitud["id"] | 0) > 0 &&
        idEnvio == (solicitud["id_solicitud"] | "") &&
        (!consumo || (solicitud["id_servicio"] | 0) == servicioSeleccionado);
    if (envioConfirmado) {
      if (consumo) {
        monitorSerie.printf("Consumo del servicio #%ld registrado. Folio %d.\n",
                      static_cast<long>(servicioSeleccionado), solicitud["id"].as<int>());
      } else {
        mostrarConfirmacionAsistencia(solicitud);
        if (fechaHoraManual[0] == '\0') puerta.abrir();
      }
    } else if (codigo >= 400 && codigo < 500 && codigo != 408 && codigo != 429) {
      monitorSerie.printf("%s (HTTP %d): %s\n", consumo ? "Consumo rechazado" : "Marcación rechazada",
                    codigo, respuesta["error"] | "Revisa el lector.");
    } else {
      if (codigo > 0) {
        monitorSerie.printf("%s sin confirmar (HTTP %d): %.180s\n", consumo ? "Consumo" : "Asistencia", codigo,
                      respuesta["error"] | "La respuesta no contiene un folio válido para esta solicitud.");
      }
      if (intentosEnvio < MAX_INTENTOS_ENVIO) {
        monitorSerie.println("Reintentando la misma solicitud.");
        return;
      }
      monitorSerie.printf("%s sin confirmar. Solicitud %s.\n", consumo ? "Consumo" : "Marcación", idEnvio.c_str());
      if (consumo) {
        indicarResultado(false);
        monitorSerie.println("Pulsa # para reenviar el mismo consumo o * para salir. Revisa el historial antes de volver a registrarlo.");
        return;
      }
    }
    // En asistencia, el verde indica que la huella coincidió. En servicios, confirma el consumo.
    indicarResultado(!consumo || envioConfirmado);
    terminarEnvio();
  }

  bool buscarPlantillaSupabase(Posicion& mejor) {
    int desde = 0;
    uint16_t mejorPuntaje = 0;
    bool empate = false;
    bool hayPlantillas = false;
    const uint32_t limite = millis() + 120000;
    do {
      JsonDocument consulta, respuesta;
      consulta["accion"] = "plantillas";
      consulta["desde"] = desde;
      String json;
      serializeJson(consulta, json);
      const int codigo = consultarLectorSupabase(json, respuesta);
      const JsonArrayConst filas = respuesta["plantillas"];
      if (codigo != 200 || respuesta["ok"] != true || filas.isNull()) {
        monitorSerie.printf("No se pudieron consultar las huellas en Supabase (HTTP %d): %s\n",
                      codigo, respuesta["error"] | "Revisa la conexión y la Edge Function.");
        return false;
      }
      for (JsonVariantConst fila : filas) {
        if (!tiempo(limite)) {
          monitorSerie.println("Tiempo agotado al comparar las huellas de Supabase.");
          return false;
        }
        servidor.handleClient();
        hayPlantillas = true;
        const char* hex = fila["hex"] | "";
        const size_t longitudHex = strlen(hex);
        const size_t tamano = longitudHex / 2;
        const int posicion = fila["id_plantilla"] | -1;
        uint8_t digest[32], verificacion[32];
        if (posicion < 0 || posicion > 65535 || longitudHex % 2 ||
            tamano < 128 || tamano > sizeof(plantilla) ||
            !desdeHex(hex, plantilla, tamano) || !hash(plantilla, tamano, digest)) {
          monitorSerie.println("Supabase devolvió una plantilla inválida.");
          return false;
        }
        size_t recibido = 0;
        if (!sensor.cargarPlantillaTemporal(plantilla, tamano, recibido) || recibido != tamano ||
            !hash(plantilla, recibido, verificacion) || memcmp(digest, verificacion, sizeof(digest)) != 0) {
          monitorSerie.println("El AS608 no pudo cargar o verificar la plantilla de Supabase.");
          return false;
        }
        uint16_t puntaje = 0;
        const uint8_t resultado = sensor.compararPlantillaTemporal(puntaje);
        if (resultado == FINGERPRINT_NOMATCH || resultado == FINGERPRINT_NOTFOUND) continue;
        if (resultado != FINGERPRINT_OK) {
          monitorSerie.printf("Error al comparar la huella (0x%02X).\n", static_cast<unsigned>(resultado));
          return false;
        }
        if (mejor.numero < 0 || puntaje > mejorPuntaje) {
          mejor.numero = posicion;
          memcpy(mejor.hash, digest, sizeof(mejor.hash));
          mejorPuntaje = puntaje;
          empate = false;
        } else if (puntaje == mejorPuntaje) {
          empate = true;
        }
      }
      const JsonVariantConst siguiente = respuesta["siguiente"];
      if (siguiente.isNull()) break;
      if (!siguiente.is<int>() || siguiente.as<int>() <= desde || filas.size() == 0) {
        monitorSerie.println("Supabase devolvió una página de huellas inválida.");
        return false;
      }
      desde = siguiente.as<int>();
      if (!tiempo(limite)) {
        monitorSerie.println("Tiempo agotado al consultar las huellas de Supabase.");
        return false;
      }
    } while (true);

    if (!hayPlantillas) monitorSerie.println("Supabase no tiene huellas activas asignadas a este lector.");
    else if (empate) monitorSerie.println("Hay más de una coincidencia con el mismo puntaje. Vuelve a colocar el dedo.");
    else if (mejor.numero < 0) monitorSerie.println("La huella no coincide con las plantillas de Supabase.");
    return mejor.numero >= 0 && !empate;
  }

  void atenderOperacionHuella() {
    if (modo == Modo::Huella || fase != Fase::Libre) return;
    const bool consumo = modo == Modo::Servicios;
    if (cuerpoEnvio.length()) {
      if (intentosEnvio >= MAX_INTENTOS_ENVIO || (intentosEnvio && millis() - ultimoEnvio < 2500)) return;
      intentosEnvio++;
      enviarSolicitudBiometrica();
      ultimoEnvio = millis();
      return;
    }
    bool esperandoDedo = consumo ? servicioSeleccionado != 0 : tipoMarca != nullptr;
    if (esperandoDedo && millis() - inicioEspera >= 30000) {
      indicarResultado(false);
      cancelarCaptura();
      esperandoDedo = false;
      monitorSerie.println(consumo ? "Tiempo agotado. Escribe de nuevo el ID del servicio y pulsa #."
                             : "Tiempo agotado. Selecciona el tipo de marcación para intentarlo de nuevo.");
    }
    if ((!esperandoDedo && !exigirRetiro) || millis() - ultimoSondeo < 150) return;
    ultimoSondeo = millis();
    const uint8_t imagen = sensor.detectarDedo();
    if (imagen == FINGERPRINT_NOFINGER) { exigirRetiro = false; return; }
    if (exigirRetiro) return;
    exigirRetiro = true;
    const uint8_t codigo = imagen == FINGERPRINT_OK ? sensor.prepararComparacion() : imagen;
    if (codigo != FINGERPRINT_OK) {
      indicarResultado(false);
      monitorSerie.printf("Lectura fallida en el AS608 (0x%02X). Retira el dedo.\n", static_cast<unsigned>(codigo));
      return;
    }
    monitorSerie.println("Consultando y comparando las huellas de Supabase.");
    Posicion coincidencia;
    const bool encontrada = buscarPlantillaSupabase(coincidencia);
    memset(plantilla, 0, sizeof(plantilla));
    if (!encontrada) {
      indicarResultado(false);
      cancelarCaptura();
      mostrarModo();
      return;
    }
    monitorSerie.printf("Coincidencia con la credencial %d. Guardando %s.\n", coincidencia.numero,
                  consumo ? "consumo" : "asistencia");
    String huellaHash;
    agregarHex(huellaHash, coincidencia.hash, sizeof(coincidencia.hash));
    uint8_t uuid[16];
    esp_fill_random(uuid, sizeof(uuid));
    uuid[6] = (uuid[6] & 0x0F) | 0x40;
    uuid[8] = (uuid[8] & 0x3F) | 0x80;
    idEnvio = "";
    for (size_t i = 0; i < sizeof(uuid); i++) {
      if (i == 4 || i == 6 || i == 8 || i == 10) idEnvio += '-';
      agregarHex(idEnvio, uuid + i, 1);
    }
    JsonDocument datos;
    datos["id_solicitud"] = idEnvio;
    datos["id_plantilla"] = coincidencia.numero;
    datos["hash_plantilla"] = huellaHash;
    if (consumo) {
      datos["accion"] = "registrar_consumo";
      datos["id_servicio"] = servicioSeleccionado;
    } else {
      datos["tipo"] = tipoMarca;
      if (fechaHoraManual[0]) datos["fecha_hora_manual"] = fechaHoraManual;
    }
    intentosEnvio = 0;
    if (idEnvio.length() != 36 || huellaHash.length() != 64 || datos.overflowed() ||
        serializeJson(datos, cuerpoEnvio) != measureJson(datos)) {
      indicarResultado(false);
      monitorSerie.println("No se pudo preparar la solicitud.");
      terminarEnvio();
    }
  }

  bool atenderTeclaServicio(char tecla) {
    if (tecla == '*') {
      cancelarCaptura();
      mostrarModo();
      return true;
    }
    if (tecla == '#') {
      if (servicioSeleccionado == 0) prepararConsumo();
      return true;
    }
    if (tecla < '0' || tecla > '9') return false;
    if (servicioSeleccionado != 0 || idServicioTeclado < 0) return true;
    const int32_t digito = tecla - '0';
    if (idServicioTeclado > (INT32_MAX - digito) / 10) {
      idServicioTeclado = -1;
      indicarResultado(false);
      monitorSerie.println("ID fuera de rango. Pulsa * para borrarlo.");
      return true;
    }
    idServicioTeclado = idServicioTeclado * 10 + digito;
    monitorSerie.printf("ID de servicio: %ld\n", static_cast<long>(idServicioTeclado));
    return true;
  }

  char leerTeclado() {
    char encontrada = '\0';
    for (size_t fila = 0; fila < 4; fila++) {
      digitalWrite(FILAS_TECLADO[fila], LOW);
      pinMode(FILAS_TECLADO[fila], OUTPUT);
      delayMicroseconds(10);

      for (size_t columna = 0; columna < 4; columna++) {
        if (digitalRead(COLUMNAS_TECLADO[columna]) == LOW) {
          encontrada = encontrada ? '?' : MAPA_TECLADO[fila][columna];
        }
      }

      pinMode(FILAS_TECLADO[fila], INPUT);
    }
    return encontrada;
  }

  void atenderTeclado() {
    const char lectura = leerTeclado();
    if (lectura != ultimaLectura) {
      ultimaLectura = lectura;
      cambioLectura = millis();
    }
    if (lectura == teclaEstable || millis() - cambioLectura < 30) return;

    teclaEstable = lectura;
    if (lectura == '\0') {
      teclaLiberada = true;
      return;
    }
    if (!teclaLiberada) return;
    teclaLiberada = false;
    if (cuerpoEnvio.length()) {
      if (modo == Modo::Servicios && intentosEnvio >= MAX_INTENTOS_ENVIO) {
        if (lectura == '#') intentosEnvio = 0;
        if (lectura == '*') terminarEnvio();
      }
      return;
    }
    if (modo == Modo::Asistencia) {
      if (lectura == '*') {
        cancelarCaptura();
        mostrarModo();
        return;
      }
      if (lectura >= '0' && lectura <= '9') {
        if (tipoFechaManual) {
          aceptarDigitoFechaManual(lectura);
        } else if (lectura >= '1' && lectura <= '4') {
          cancelarCaptura();
          const char* tipo = lectura == '1' || lectura == '3' ? "entrada" : "salida";
          if (lectura <= '2') {
            prepararMarca(tipo);
          } else {
            tipoFechaManual = tipo;
            monitorSerie.printf("Prueba de %s. Escribe DDMMHHMM (año 2026). Pulsa * para cancelar.\n", tipo);
          }
        }
        return;
      }
    } else if (modo == Modo::Servicios && atenderTeclaServicio(lectura)) return;
    Modo nuevoModo;
    switch (lectura) {
      case 'A': nuevoModo = Modo::Huella; break;
      case 'B': nuevoModo = Modo::Asistencia; break;
      case 'C': nuevoModo = Modo::Servicios; break;
      default: return;
    }
    if (nuevoModo == modo) return;
    if (fase != Fase::Libre) {
      monitorSerie.println("Termina el registro pendiente antes de cambiar de modo.");
      return;
    }

    cancelarCaptura();
    modo = nuevoModo;
    indicarModo();
    mostrarModo();
  }

  static bool tiempo(uint32_t limite) {
    return static_cast<int32_t>(limite - millis()) > 0;
  }

  static bool esUuid(const char* id) {
    if (strlen(id) != 36) return false;
    for (int i = 0; i < 36; i++) {
      if (i == 8 || i == 13 || i == 18 || i == 23) {
        if (id[i] != '-') return false;
      } else if (!strchr("0123456789abcdefABCDEF", id[i])) return false;
    }
    return true;
  }

  static bool hash(const uint8_t* bytes, size_t tamano, uint8_t* salida) {
    return mbedtls_sha256(bytes, tamano, salida, 0) == 0;
  }

  static bool hash(const String& valor, uint8_t* salida) {
    return hash(reinterpret_cast<const uint8_t*>(valor.c_str()), valor.length(), salida);
  }

  static void agregarHex(String& salida, const uint8_t* bytes, size_t tamano) {
    constexpr char digitos[] = "0123456789abcdef";
    for (size_t i = 0; i < tamano; i++) {
      salida += digitos[bytes[i] >> 4];
      salida += digitos[bytes[i] & 15];
    }
  }

  static bool desdeHex(const char* entrada, uint8_t* salida, size_t tamano) {
    constexpr char digitos[] = "0123456789abcdef";
    if (strlen(entrada) != tamano * 2) return false;
    for (size_t i = 0; i < tamano; i++) {
      const char* alto = strchr(digitos, entrada[i * 2]);
      const char* bajo = strchr(digitos, entrada[i * 2 + 1]);
      if (!alto || !bajo) return false;
      salida[i] = ((alto - digitos) << 4) | (bajo - digitos);
    }
    return true;
  }

  static bool leerPosicion(JsonVariantConst dato, Posicion& salida) {
    if (!dato["posicion"].is<int>()) return false;
    const int numero = dato["posicion"].as<int>();
    if (numero < 0 || numero > 65535 || !desdeHex(dato["hash"] | "", salida.hash, sizeof(salida.hash))) return false;
    salida.numero = numero;
    return true;
  }

  void cabeceras() {
    servidor.sendHeader("Access-Control-Allow-Origin", "*");
    servidor.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    servidor.sendHeader("Access-Control-Allow-Headers", "Content-Type");
    servidor.sendHeader("Cache-Control", "no-store");
  }

  void responder(int codigo, const JsonDocument& doc) {
    String json;
    serializeJson(doc, json);
    cabeceras();
    servidor.send(codigo, "application/json", json);
  }

  void fallarHttp(int codigo, const char* mensaje) {
    JsonDocument doc;
    doc["error"] = mensaje;
    responder(codigo, doc);
  }

  void responderEstado(const char* estado, int codigo = 200) {
    JsonDocument doc;
    doc["estado"] = estado;
    if (strcmp(estado, "capturando") == 0) {
      doc["paso"] = fase == Fase::Capturando ? sensor.indicacion() : "preparando";
    }
    responder(codigo, doc);
  }

  void informar() {
    contactoPuerta.atender();
    if (!nonce.length() || !tiempo(venceNonce)) {
      uint8_t bytes[16];
      esp_fill_random(bytes, sizeof(bytes));
      nonce = "";
      agregarHex(nonce, bytes, sizeof(bytes));
      venceNonce = millis() + 45000;
    }
    JsonDocument doc;
    doc["identificador"] = ID_LECTOR;
    doc["gestiona_credenciales"] = true;
    doc["estado_puerta"] = contactoPuerta.estado();
    doc["nonce"] = nonce;
    if (idSolicitud.length()) doc["id_solicitud"] = idSolicitud;
    else doc["id_solicitud"] = nullptr;
    responder(200, doc);
  }

  bool descifrarOrden(JsonDocument& orden) {
    const String cuerpo = servidor.arg("plain");
    if (cuerpo.length() > 1300) return false;
    JsonDocument sobre;
    if (deserializeJson(sobre, cuerpo)) return false;
    const char* datos = sobre["datos"] | "";
    const size_t caracteres = strlen(datos);
    uint8_t iv[12], cifrado[512], claro[512];
    if (caracteres < 34 || caracteres % 2 || caracteres / 2 > sizeof(cifrado) ||
        !desdeHex(sobre["iv"] | "", iv, sizeof(iv)) || !desdeHex(datos, cifrado, caracteres / 2)) return false;

    const size_t longitud = caracteres / 2 - 16;
    mbedtls_gcm_context gcm;
    mbedtls_gcm_init(&gcm);
    const bool valido = mbedtls_gcm_setkey(&gcm, MBEDTLS_CIPHER_ID_AES, claveOrden, 256) == 0 &&
      mbedtls_gcm_auth_decrypt(&gcm, longitud, iv, sizeof(iv), nullptr, 0,
                              cifrado + longitud, 16, cifrado, claro) == 0;
    mbedtls_gcm_free(&gcm);
    return valido && !deserializeJson(orden, reinterpret_cast<const char*>(claro), longitud);
  }

  bool sellarResultado(const char* motivo, size_t tamano) {
    JsonDocument doc;
    doc["identificador"] = ID_LECTOR;
    doc["id_solicitud"] = idSolicitud;
    if (motivo) {
      doc["accion"] = "fallar";
      doc["motivo"] = motivo;
    } else if (registro.version == REGISTRO_BORRADO) {
      doc["accion"] = "borrar";
    } else {
      String hex;
      if (!hex.reserve(tamano * 2 + 1)) return false;
      agregarHex(hex, plantilla, tamano);
      doc["accion"] = "confirmar";
      doc["id_plantilla"] = registro.posicion;
      doc["plantilla_hex"] = hex;
    }
    String claro;
    if (doc.overflowed() || serializeJson(doc, claro) == 0) return false;

    const size_t longitud = claro.length();
    std::unique_ptr<uint8_t[]> cifrado(new (std::nothrow) uint8_t[longitud]);
    if (!cifrado) return false;
    uint8_t iv[12], tag[16];
    esp_fill_random(iv, sizeof(iv));
    mbedtls_gcm_context gcm;
    mbedtls_gcm_init(&gcm);
    const bool exito = mbedtls_gcm_setkey(&gcm, MBEDTLS_CIPHER_ID_AES, claveResultado, 256) == 0 &&
      mbedtls_gcm_crypt_and_tag(&gcm, MBEDTLS_GCM_ENCRYPT, longitud, iv, sizeof(iv), nullptr, 0,
                               reinterpret_cast<const uint8_t*>(claro.c_str()), cifrado.get(), sizeof(tag), tag) == 0;
    mbedtls_gcm_free(&gcm);
    if (!exito) return false;

    String ivHex, datosHex;
    if (!datosHex.reserve((longitud + sizeof(tag)) * 2 + 1)) return false;
    agregarHex(ivHex, iv, sizeof(iv));
    agregarHex(datosHex, cifrado.get(), longitud);
    agregarHex(datosHex, tag, sizeof(tag));
    JsonDocument respuesta;
    respuesta["estado"] = "resultado";
    respuesta["resultado"]["iv"] = ivHex;
    respuesta["resultado"]["datos"] = datosHex;
    if (respuesta.overflowed()) return false;
    resultado = "";
    if (serializeJson(respuesta, resultado) == 0) return false;
    fase = Fase::Resultado;
    return true;
  }

  void recibirOrden() {
    JsonDocument orden;
    if (!descifrarOrden(orden) || strcmp(orden["identificador"] | "", ID_LECTOR) != 0) {
      fallarHttp(403, "El lector rechazó la orden. Revisa ID_LECTOR y su clave.");
      return;
    }
    const char* id = orden["id_solicitud"] | "";
    if (!esUuid(id)) { fallarHttp(400, "Solicitud inválida."); return; }
    if (fase != Fase::Libre && idSolicitud != id) {
      fallarHttp(409, "Hay otra captura pendiente. Sincronízala primero.");
      return;
    }
    if (strcmp(orden["accion"] | "", "cerrar") == 0 && orden["confirmada"].is<bool>()) {
      if (fase == Fase::Libre) { responderEstado("cerrada"); return; }
      if (fase == Fase::Capturando || fase == Fase::Programada) { responderEstado("capturando", 202); return; }
      if (fase != Fase::Cerrar) {
        const bool exito = orden["confirmada"].as<bool>();
        Posicion solicitada;
        const bool necesitaRetiro = exito && (registro.version == REGISTRO_BORRADO ||
          operacion != Operacion::Registrar || !orden["retiro"].isNull());
        if (necesitaRetiro && (!leerPosicion(orden["retiro"], solicitada) ||
            (registro.version == REGISTRO_CAPTURA && solicitada.numero == registro.posicion))) {
          fallarHttp(400, "El cierre no identifica la posición anterior.");
          return;
        }
        confirmada = exito;
        retiro = solicitada;
        faseAnterior = fase;
        fase = Fase::Cerrar;
      }
      responderEstado("cerrando", 202);
      return;
    }
    if (strcmp(orden["accion"] | "", "capturar") != 0) {
      fallarHttp(400, "Acción inválida.");
      return;
    }
    if (fase == Fase::Resultado) {
      if (errorLocal) { fallarHttp(409, errorLocal); return; }
      cabeceras();
      servidor.send(200, "application/json", resultado);
      return;
    }
    if (fase != Fase::Libre) {
      if (errorLocal) fallarHttp(409, errorLocal);
      else responderEstado("capturando", 202);
      return;
    }
    if (modo != Modo::Huella) {
      fallarHttp(409, "Pulsa A en el teclado para volver al registro de huellas.");
      return;
    }
    const uint32_t vigencia = orden["vigencia_ms"] | 0UL;
    if (!nonce.length() || !tiempo(venceNonce) || nonce != (orden["nonce"] | "") ||
        vigencia < 1000 || vigencia > 120000) {
      fallarHttp(409, "La orden venció. Sincroniza la captura desde la web.");
      return;
    }
    const char* tipo = orden["operacion"] | "registrar";
    Posicion anteriorOrden;
    if (strcmp(tipo, "registrar") == 0) {
      operacion = Operacion::Registrar;
    } else {
      if ((strcmp(tipo, "reemplazar") != 0 && strcmp(tipo, "borrar") != 0) ||
          !leerPosicion(orden["anterior"], anteriorOrden)) {
        fallarHttp(400, "La orden no identifica la huella que se va a modificar.");
        return;
      }
      operacion = strcmp(tipo, "borrar") == 0 ? Operacion::Borrar : Operacion::Reemplazar;
    }
    anterior = anteriorOrden;
    nonce = "";
    idSolicitud = id;
    errorCapturaIndicado = false;
    plazo = millis() + vigencia;
    fase = Fase::Programada;
    responderEstado("capturando", 202);
  }

  bool cargarRegistro() {
    if (!memoria.isKey(CLAVE_NVS)) return true;
    if (memoria.getBytesLength(CLAVE_NVS) != sizeof(registro) ||
        memoria.getBytes(CLAVE_NVS, &registro, sizeof(registro)) != sizeof(registro) ||
        (registro.version != REGISTRO_CAPTURA && registro.version != REGISTRO_BORRADO) ||
        (registro.version == REGISTRO_CAPTURA && registro.posicion == 0) || registro.id[36] != '\0' ||
        !esUuid(registro.id) || memcmp(registro.lector, hashLector, sizeof(hashLector)) != 0) return false;
    idSolicitud = registro.id;
    fase = Fase::Recuperar;
    return true;
  }

  bool guardarRegistro(uint32_t version, uint16_t posicion, const uint8_t* huellaHash) {
    RegistroLocal nuevo{};
    nuevo.version = version;
    nuevo.posicion = posicion;
    memcpy(nuevo.id, idSolicitud.c_str(), sizeof(nuevo.id));
    memcpy(nuevo.lector, hashLector, sizeof(hashLector));
    memcpy(nuevo.hash, huellaHash, sizeof(nuevo.hash));
    if (memoria.putBytes(CLAVE_NVS, &nuevo, sizeof(nuevo)) != sizeof(nuevo)) return false;
    registro = nuevo;
    return true;
  }

  bool leerPlantillaGuardada(size_t& tamano) {
    uint8_t comprobacion[32];
    return sensor.leer(registro.posicion, plantilla, tamano) && hash(plantilla, tamano, comprobacion) &&
           memcmp(comprobacion, registro.hash, sizeof(comprobacion)) == 0;
  }

  Verificacion verificarPosicion(const Posicion& posicion) {
    size_t tamano;
    uint8_t digest[32];
    if (sensor.leer(posicion.numero, plantilla, tamano)) {
      return hash(plantilla, tamano, digest) && memcmp(digest, posicion.hash, sizeof(digest)) == 0
        ? Verificacion::Coincide : Verificacion::Desconocida;
    }
    return sensor.consultarPosicion(posicion.numero) == SensorHuellas::Ocupacion::Libre
      ? Verificacion::Libre : Verificacion::Desconocida;
  }

  bool retirarPosicion(const Posicion& posicion) {
    if (!sensor.disponible()) return false;
    const auto estado = verificarPosicion(posicion);
    return estado == Verificacion::Libre || (estado == Verificacion::Coincide && sensor.borrar(posicion.numero));
  }

  void recuperar() {
    siguienteVerificacion = millis() + 2500;
    errorLocal = "El ESP32 está verificando la posición guardada. Sincroniza cuando el AS608 esté listo.";
    if (registro.version == REGISTRO_BORRADO) {
      if (sellarResultado(nullptr, 0)) errorLocal = nullptr;
      return;
    }
    if (!sensor.disponible()) return;
    size_t tamano;
    if (leerPlantillaGuardada(tamano)) {
      if (sellarResultado(nullptr, tamano)) errorLocal = nullptr;
    } else {
      const auto ocupacion = sensor.consultarPosicion(registro.posicion);
      if (fase == Fase::Recuperar && ocupacion == SensorHuellas::Ocupacion::Libre &&
          sellarResultado("captura_fallida", 0)) {
        errorLocal = nullptr;
        indicarResultado(false);
        errorCapturaIndicado = true;
      }
    }
  }

  const char* capturar() {
    if (!sensor.disponible()) return "lector_no_disponible";
    if (anterior.numero >= 0 && verificarPosicion(anterior) == Verificacion::Desconocida) {
      return "posicion_anterior_no_verificable";
    }
    if (operacion == Operacion::Borrar) {
      if (!tiempo(plazo) || !guardarRegistro(REGISTRO_BORRADO, anterior.numero, anterior.hash)) return "captura_fallida";
      fase = Fase::Recuperar;
      recuperar();
      return nullptr;
    }
    const int posicion = sensor.buscarPosicionLibre(plazo, anterior.numero);
    if (posicion == SensorHuellas::SIN_ESPACIO) return "sin_espacio";
    if (posicion == SensorHuellas::POSICIONES_DESCONOCIDAS) return "lector_no_disponible";
    size_t tamano;
    if (const char* motivo = sensor.capturar(plazo, plantilla, tamano, anterior.numero)) return motivo;
    uint8_t digest[32];
    if (!tiempo(plazo) || !hash(plantilla, tamano, digest) ||
        !guardarRegistro(REGISTRO_CAPTURA, posicion, digest)) return "captura_fallida";
    if (!sensor.guardar(posicion)) monitorSerie.println("El sensor no confirmó la escritura. Se verificará la posición.");
    fase = Fase::Recuperar;
    recuperar();
    return nullptr;
  }

  void cerrar() {
    Posicion eliminar = retiro;
    if (!confirmada && registro.version == REGISTRO_CAPTURA) {
      eliminar.numero = registro.posicion;
      memcpy(eliminar.hash, registro.hash, sizeof(eliminar.hash));
    }
    if (eliminar.numero >= 0 && !retirarPosicion(eliminar)) {
      monitorSerie.println("No se pudo retirar la posición. Se conserva para sincronizar de nuevo.");
      fase = faseAnterior;
      return;
    }
    if (registro.version != 0) {
      if (!memoria.remove(CLAVE_NVS) && memoria.isKey(CLAVE_NVS)) {
        fase = faseAnterior;
        return;
      }
    }
    monitorSerie.println(confirmada ? "Cambio de huella sincronizado con Supabase." : "Solicitud cerrada.");
    if (operacion != Operacion::Borrar && registro.version != REGISTRO_BORRADO &&
        (confirmada || !errorCapturaIndicado)) indicarResultado(confirmada);
    registro = RegistroLocal{};
    idSolicitud = "";
    resultado = "";
    nonce = "";
    operacion = Operacion::Registrar;
    anterior = Posicion{};
    retiro = Posicion{};
    errorLocal = nullptr;
    memset(plantilla, 0, sizeof(plantilla));
    fase = Fase::Libre;
  }

public:
  RegistroWifi() : sensor(servidor) {}

  void iniciar() {
    Serial.begin(115200);
    contactoPuerta.iniciar();
    puerta.iniciar();
    pinMode(PIN_LED_VERDE, OUTPUT);
    pinMode(PIN_LED_ROJO, OUTPUT);
    digitalWrite(PIN_LED_VERDE, LOW);
    digitalWrite(PIN_LED_ROJO, LOW);
    if (strlen(CLAVE_LECTOR) != 64 || strspn(CLAVE_LECTOR, "0123456789abcdef") != 64 ||
        strcmp(WIFI_SSID, "NOMBRE_DE_TU_WIFI") == 0 || !strlen(WIFI_SSID)) {
      monitorSerie.println("Completa el Wi-Fi y CLAVE_LECTOR al inicio del sketch.");
      return;
    }
    if (!hash(String("lector-wifi:v1:orden:") + CLAVE_LECTOR, claveOrden) ||
        !hash(String("lector-wifi:v1:resultado:") + CLAVE_LECTOR, claveResultado) ||
        !hash(String(ID_LECTOR) + "|" + CLAVE_LECTOR, hashLector) ||
        !memoria.begin("reg-wifi", false) || !cargarRegistro()) {
      monitorSerie.println("No se pudo abrir el registro local. Conserva la posición y la configuración originales.");
      return;
    }

    sensor.iniciar(PIN_RX_AS608, PIN_TX_AS608, BAUD_AS608);
    delay(1000);
    monitorSerie.println(sensor.disponible() ? "AS608 conectado." : "AS608 sin respuesta. Revisa UART y alimentación.");
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    configTzTime("UTC0", "pool.ntp.org", "time.nist.gov");
    telemetria.iniciar();
    uint8_t bytesMonitor[16];
    esp_fill_random(bytesMonitor, sizeof(bytesMonitor));
    agregarHex(accesoMonitor, bytesMonitor, sizeof(bytesMonitor));
    servidor.on("/", HTTP_GET, [this] {
      servidor.send_P(200, "text/html; charset=utf-8", PAGINA_MONITOR);
    });
    servidor.on("/monitor", HTTP_GET, [this] {
      servidor.sendHeader("Cache-Control", "no-store");
      if (accesoMonitor.length() != 32 || servidor.header("Authorization") != "Bearer " + accesoMonitor) {
        servidor.send(403);
        return;
      }
      servidor.sendHeader("X-Modo", String(static_cast<char>(modo)));
      servidor.sendHeader("X-Nombre-Modo", nombreModo());
      servidor.send(200, "text/plain; charset=utf-8", monitorSerie.texto());
    });
    servidor.on("/estado", HTTP_GET, [this] { informar(); });
    servidor.on("/orden", HTTP_POST, [this] { recibirOrden(); });
    servidor.on("/orden", HTTP_OPTIONS, [this] {
      cabeceras();
      servidor.send(204);
    });
    servidor.on("/estado", HTTP_OPTIONS, [this] {
      cabeceras();
      servidor.send(204);
    });
    servidor.onNotFound([this] { fallarHttp(404, "Ruta desconocida."); });
    servidor.begin();
    listo = true;
    monitorSerie.println("Esperando conexión Wi-Fi.");
    for (uint8_t pin : FILAS_TECLADO) pinMode(pin, INPUT);
    for (uint8_t pin : COLUMNAS_TECLADO) pinMode(pin, INPUT_PULLUP);
    pinMode(PIN_RGB_ROJO, OUTPUT);
    pinMode(PIN_RGB_VERDE, OUTPUT);
    pinMode(PIN_RGB_AZUL, OUTPUT);
    indicarModo();
    monitorSerie.println("Teclado: A = registrar huella, B = registrar asistencia, C = servicios");
    mostrarModo();
  }

  void atender() {
    atenderLed();
    contactoPuerta.atender();
    if (!listo) { delay(1000); return; }
    const bool aperturaPrevia = puerta.aperturaActiva();
    const bool moviendoPuerta = puerta.atender();
    const bool aperturaActiva = puerta.aperturaActiva();
    const char* estadoPuerta = aperturaActiva ? "abierta" : contactoPuerta.estado();
    telemetria.registrar(estadoPuerta, static_cast<char>(modo), aperturaActiva && !aperturaPrevia);
    // Termina el movimiento antes de iniciar otra captura o una petición de red.
    if (moviendoPuerta) { delay(5); return; }
    atenderTeclado();
    const bool wifiConectado = WiFi.status() == WL_CONNECTED;
    if (wifiConectado) {
      if (!ipMostrada) {
        ipMostrada = true;
        monitorSerie.print("IP del lector: ");
        monitorSerie.println(WiFi.localIP());
        // El enlace de acceso solo se entrega por USB.
        Serial.printf("Monitor web: http://%s/#%s\n", WiFi.localIP().toString().c_str(), accesoMonitor.c_str());
      }
      servidor.handleClient();
    } else {
      ipMostrada = false;
    }
    if (fase == Fase::Programada) {
      fase = Fase::Capturando;
      monitorSerie.println("Solicitud recibida.");
      if (const char* motivo = capturar()) {
        if (operacion != Operacion::Borrar) {
          indicarResultado(false);
          errorCapturaIndicado = true;
        }
        if (!sellarResultado(motivo, 0)) {
          fase = Fase::Resultado;
          errorLocal = "El lector no pudo preparar el resultado cifrado.";
        }
      }
    } else if (fase == Fase::Recuperar && !tiempo(siguienteVerificacion)) {
      recuperar();
    } else if (fase == Fase::Cerrar) {
      cerrar();
    }
    if (fase == Fase::Libre && !tipoMarca && !tipoFechaManual &&
        !idServicioTeclado && !servicioSeleccionado && !cuerpoEnvio.length()) {
      telemetria.atender();
    }
    atenderOperacionHuella();
    delay(5);
  }
};

RegistroWifi registro;

void setup() {
  registro.iniciar();
}

void loop() {
  registro.atender();
}
