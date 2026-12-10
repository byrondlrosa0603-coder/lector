# Lector de asistencia

Portal de gestión de acceso y asistencia con una aplicación web, una aplicación Android y un lector de huellas ESP32 con sensor AS608.

## Inicio rápido

La aplicación ya viene configurada para conectarse al proyecto Supabase existente. Instala Node.js 24.3 o posterior de la rama 24, o Node.js 26, con npm. Abre una terminal en `Codigo/lector`, donde está `package.json`, e instala las dependencias.

```bash
npm ci
```

Después, inicia la web con `npm run web` o abre la app en Android siguiendo los pasos de abajo. Entra con el ID o correo y la contraseña de un empleado registrado.

## Ejecutar y compilar la web

Para iniciar la web en modo de desarrollo, ejecuta este comando y abre la dirección local que muestre Expo.

```bash
npm run web
```

Para generar la versión web y probarla en local, ejecuta estos comandos. La compilación se guarda en `dist/`.

```bash
npx expo export --platform web
npx expo serve
```

## Ejecutar y compilar en Android

Para probar en un teléfono, abre Expo Go compatible con el SDK del proyecto. Conecta el teléfono y la computadora a la misma red Wi-Fi, ejecuta el siguiente comando y escanea el QR desde Expo Go.

```bash
npm start
```

Si ya tienes un emulador Android en marcha, puedes abrir Expo Go en él con `npm run android`.

Para compilar e instalar una versión de depuración, instala Android Studio, configura el SDK de Android y abre un emulador o conecta un teléfono con la depuración USB activada. El siguiente comando compila la app, la instala y arranca el servidor de desarrollo. [Configuración de compilación local de Expo](https://docs.expo.dev/guides/local-app-development/)

```bash
npx expo run:android --device
```

### Generar un APK para instalar en Android

**En la computadora con Windows**

1. Instala Android Studio con el SDK de Android y configura Java para Gradle. [Preparar el entorno Android](https://docs.expo.dev/guides/local-app-development/)
2. Desde `Codigo/lector`, después de instalar las dependencias, genera el proyecto nativo y compila el APK de la variante `release`.

   ```powershell
   npx expo prebuild --platform android
   cd android
   .\gradlew.bat :app:assembleRelease
   ```

   Si Expo te pide un identificador de paquete, puedes usar `com.asistencia.lector`.
3. Busca `android/app/build/outputs/apk/release/app-release.apk` desde la raíz del proyecto y copia el archivo al teléfono.

**En el teléfono Android**

1. Abre `app-release.apk` desde la app de archivos y autoriza la instalación desde ese origen si Android lo solicita.
2. Pulsa **Instalar** y abre **Lector** desde el menú de aplicaciones.

El APK incluye el código de la aplicación y usa la firma de prueba que trae la plantilla local de Expo. [Compilar variantes de Android con Expo](https://docs.expo.dev/more/expo-cli/#compiling-android)

## Monitor del lector desde la PC

Sube el sketch actualizado de la carpeta `esp32/RegistroHuellasWifi` con sus archivos `.h` y tu configuración habitual. Abre el monitor serie de Arduino a **115200 baudios**. Cuando se conecte al Wi-Fi, copia el enlace completo que aparece junto a **Monitor web** y ábrelo en el navegador de una PC conectada a la misma red local. Si el lector ya arrancó y perdiste el enlace, puedes pulsar **EN/RESET** cuando esté libre para que vuelva a imprimirlo.

La página muestra el modo del teclado y los mensajes recientes del sketch, incluidos los anteriores a la apertura de la página. Conserva hasta 4 KiB en la memoria del ESP32 y se actualiza aproximadamente cada segundo y medio mientras el lector responde. Tras reiniciar la placa, usa el nuevo enlace del monitor serie.

## Compilar y ejecutar el lector ESP32

1. Instala Arduino IDE y el paquete de placas **esp32** de Espressif. En el gestor de bibliotecas instala **Adafruit Fingerprint Sensor Library**, **ArduinoJson** versión 7 y **ESP32Servo**. [Instalación del paquete ESP32](https://docs.espressif.com/projects/arduino-esp32/en/latest/installing.html)
2. Abre [RegistroHuellasWifi.ino](esp32/RegistroHuellasWifi/RegistroHuellasWifi.ino). Para configurarlo con tus datos, guarda una copia local en una carpeta llamada `RegistroHuellasWifi` y completa `WIFI_SSID`, `WIFI_PASSWORD`, `ID_LECTOR` y `CLAVE_LECTOR` al inicio del archivo. Usa el identificador del lector registrado y la clave original asociada a ese identificador en el secreto `HUELLAS_WIFI_CLAVES` de Supabase.
3. Conecta el TX del AS608 al GPIO 16 del ESP32 y el RX al GPIO 17, con tierra común y la alimentación correspondiente al módulo. Los pines se configuran en `PIN_RX_AS608` y `PIN_TX_AS608`.
4. Conecta el ESP32 por USB, selecciona su placa y puerto en Arduino IDE y pulsa **Verificar** para compilar. Después pulsa **Subir**. Abre el **Monitor serie** a `115200` baudios y copia la dirección que aparece junto a `IP del lector`.
5. Abre la app de Android o el portal web e inicia sesión con una cuenta administrativa. En **Editar → Huellas** puedes consultar las huellas registradas. Para registrar una, conecta el teléfono o la computadora a la misma red Wi-Fi que el ESP32, pulsa **A** en el teclado del lector, escribe su IP en el portal y pulsa **Conectar lector**. Selecciona al empleado, pulsa **Solicitar captura** y sigue las indicaciones en el AS608.

## Habilitar el modo B de asistencia

1. En el proyecto que ya contiene las huellas y las tablas del esquema escolar V3, aplica [registro-asistencia.sql](supabase/registro-asistencia.sql). El script conserva las marcaciones previas.
2. Despliega [registrar-asistencia](supabase/functions/registrar-asistencia/index.ts) con `supabase functions deploy registrar-asistencia --no-verify-jwt` en el proyecto vinculado. La función autentica al ESP32 con el identificador y la clave del lector registrado. Para otra sede, configura el secreto `ASISTENCIA_ZONA_HORARIA` con su zona IANA. El valor inicial es `America/Mexico_City`.
3. Sube el sketch Wi-Fi. Pulsa **B**, selecciona **1** para entrada o **2** para salida y coloca un dedo registrado. El Monitor Serie a **115200** muestra el folio cuando Supabase confirma. Una marcación requiere Wi-Fi y hora sincronizada. Para una nueva marcación, retira el dedo y vuelve a seleccionar el tipo.

Para probar una fecha de 2026, usa **B → 3** para entrada manual o **B → 4** para salida manual. Teclea `DDMMHHMM` con hora de 24 horas. Por ejemplo, `23110805` representa el 23 de noviembre de 2026 a las 08:05 en la zona de asistencia. El lector pedirá la huella al completar los ocho dígitos. Pulsa **\*** para cancelar. Supabase guarda estas pruebas con `fecha_manual = true` y evalúa sus duplicados por separado de las marcaciones con hora del servidor.

En el modo B, el ESP32 obtiene por HTTPS las plantillas activas asignadas al lector y las compara en la memoria temporal del AS608. La función de asistencia valida nuevamente la credencial antes de guardar la marcación.

La hora de la marcación es la de recepción en PostgreSQL. Cada marcación se evalúa contra el horario asignado al empleado en la zona horaria de asistencia. La entrada se admite hasta 30 minutos antes del inicio del periodo, una vez concluido el periodo anterior. El retardo comienza después de los 10 minutos de tolerancia. Una primera entrada a las `24:00` se interpreta como inicio a medianoche, y las salidas a `24:00` cierran la jornada del día anterior. Los reintentos de red comparten un identificador. Una segunda lectura intencional del mismo tipo y periodo se guarda como duplicada y genera su incidencia.

### Conectar el servo de la puerta

1. Conecta la señal del servo a **GPIO 4**. La fila del teclado de las teclas **1, 2, 3 y A** usa **GPIO 13**.
2. Alimenta el servo con una fuente externa del voltaje indicado por su modelo y une la tierra de esa fuente con **GND** del ESP32.
3. Sube el sketch actualizado. En el modo **B**, selecciona **1** para entrada o **2** para salida y coloca una huella registrada. Cuando Supabase confirme la marcación, el servo abre de **0° a 120°**, espera **3 segundos** y regresa a **0°**. El horario de la marcación no cambia la apertura. Las pruebas con fecha manual y los modos **A** y **C** mantienen la puerta cerrada.

### Conectar el sensor magnético de la puerta

1. Conecta un cable del contacto a **GND** y el otro a **GPIO 34**. Coloca una resistencia de **10 kΩ** entre **GPIO 34** y **3V3** para fijar la lectura cuando el contacto se abre. [Entradas del ESP32](https://docs.espressif.com/projects/esp-idf/en/latest/esp32/api-reference/peripherals/gpio.html)
2. Fija la pieza con cable al marco y el imán a la puerta. Alinea ambas piezas para que queden cerca al cerrar. Con el sensor desconectado, comprueba con el multímetro si hay continuidad cuando acercas el imán. Usa `NIVEL_PUERTA_CERRADA = LOW` si hay continuidad con el imán cerca, o `HIGH` si el contacto se abre al acercarlo.
3. Sube el sketch y abre el **Monitor Serie** a **115200**. Al abrir o cerrar, el ESP32 muestra `Sensor de puerta: abierta.` o `Sensor de puerta: cerrada.` según la posición del imán. El endpoint local `/estado` incluye el campo `estado_puerta`.

### Enviar telemetría a ThingsBoard

1. En **Entities → Devices**, crea un dispositivo para el ESP32 y copia su **Access Token**. [Configurar un dispositivo](https://thingsboard.io/docs/getting-started/1/)
2. En tu copia local del sketch, pon la URL HTTPS de tu servidor en `URL_THINGSBOARD` y pega ese token en `TOKEN_THINGSBOARD`. Sube el sketch y abre **Devices → tu dispositivo → Latest telemetry**. [Conexión HTTPS](https://thingsboard.io/docs/reference/http-api/getting-connected/)
3. Busca `modo` y `estado_puerta` en **Latest telemetry**. Cuando una huella aceptada en modo **B** activa el servo y este llega a **120°**, el ESP32 registra `estado_puerta: abierta` y `huella_aceptada: true` en la misma lectura. Al terminar el movimiento, `estado_puerta` vuelve a reflejar la lectura del imán.

El ESP32 toma una lectura al cambiar el estado o el modo, y una por minuto. Envía las lecturas con la hora del ESP32 cuando el lector está libre y guarda hasta 16 en memoria si el envío se demora. [Formato de telemetría](https://thingsboard.io/docs/reference/http-api/telemetry/)

## Consultar asistencias desde el portal

Aplica [consulta-asistencias.sql](supabase/consulta-asistencias.sql) en Supabase y actualiza [gestionar-catalogos](supabase/functions/gestionar-catalogos/index.ts). Entra con una cuenta administrativa y abre **Asistencia** para buscar por nombre, número de empleado o fecha. La consulta usa la misma zona horaria que el registro de marcaciones.

## Calendario de asistencia del empleado

1. Aplica [calendario-asistencia-empleado.sql](supabase/calendario-asistencia-empleado.sql) después de [fecha-alta-empleado.sql](supabase/fecha-alta-empleado.sql). El script instala la función de horarios y conserva las marcaciones guardadas.
2. Aplica [justificaciones-falta.sql](supabase/justificaciones-falta.sql) para que el calendario pueda consultar el estado de cada solicitud. Actualiza la función `gestionar-catalogos` con `supabase functions deploy gestionar-catalogos --no-verify-jwt` en el proyecto vinculado. La función usa el token de la aplicación para identificar al empleado.
3. En el portal administrativo, confirma la fecha de alta desde **Editar → Empleados**. Con una cuenta de empleado, abre **Asistencia** y selecciona un día para ver su estado y marcaciones.

El calendario calcula las faltas al consultar el mes, a partir de la fecha de alta y del horario asignado. Las jornadas nocturnas se muestran en el día en que empezaron. Las marcaciones válidas con fecha manual o con hora del servidor cuentan igual en el calendario. Si el job `detectar-faltas-asistencia` se activó con el flujo anterior, desactívalo en Supabase Cron al pasar al cálculo en la consulta.

## Justificar una falta

Con el calendario ya instalado, aplica [justificaciones-falta.sql](supabase/justificaciones-falta.sql), [detalle-justificacion.sql](supabase/detalle-justificacion.sql), [foto-justificacion.sql](supabase/foto-justificacion.sql) y [borrar-fotos-justificaciones.sql](supabase/borrar-fotos-justificaciones.sql), en ese orden. Después despliega la versión actual de [gestionar-catalogos](supabase/functions/gestionar-catalogos/index.ts) en el mismo proyecto.

El formulario admite una foto opcional en JPG o PNG de hasta 3 MB. La ficha que se abre con **+** muestra la imagen con un enlace temporal del bucket privado. Después de guardar una aprobación o rechazo, la función borra la foto de Storage. Si el borrado falla, lo reintenta al abrir o actualizar **Por revisar**.

En **Inicio**, selecciona una falta, abre **Solicitar justificación**, escribe el motivo y envía la solicitud. **Mis solicitudes** muestra el estado de tus envíos. En **Por revisar**, el botón **+** abre la ficha con los totales de faltas y solicitudes de la semana, el mes y el año de la falta seleccionada. Un administrativo puede resolver solicitudes ajenas desde esa ficha. La base guarda el revisor y la fecha de resolución. Las faltas aprobadas aparecen como **Falta justificada** en el calendario.

## Borrar un empleado

Aplica [borrar-empleado.sql](supabase/borrar-empleado.sql) una vez en el proyecto Supabase. En **Editar → Empleados**, selecciona **Borrar** y confirma la cuenta por nombre e ID. El borrado incluye las marcaciones, incidencias, solicitudes propias, credenciales de huella, sesiones y registros de puerta y servicios de esa cuenta en Supabase. Las revisiones de otras personas conservan el ID histórico del administrador. La operación completa se revierte si algún vínculo impide terminarla.

## Conectar otro proyecto Supabase

Si vas a usar otro proyecto Supabase, actualiza `LOGIN_URL` con la URL completa de `login-empleado` y `PUBLIC_API_KEY` con la clave pública de ese proyecto en [src/config/login.js](src/config/login.js). En el sketch Wi-Fi actualiza también `URL_ASISTENCIA` y `API_PUBLICA` para asistencia.

Prepara los datos de empleados y despliega `login-empleado`, `sesion-empleado` y `gestionar-catalogos`. Para habilitar **Editar → Huellas**, despliega `gestionar-huellas` y aplica [registro-huellas.sql](supabase/registro-huellas.sql) sobre el esquema de huellas existente. Consulta [LOGIN.md](LOGIN.md) para configurar el login y las sesiones.
