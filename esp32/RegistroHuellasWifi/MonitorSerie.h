#pragma once

#include <Arduino.h>

class MonitorSerie : public Print {
  static constexpr size_t CAPACIDAD = 4096;
  char historial[CAPACIDAD];
  size_t inicio = 0, cantidad = 0;
  bool primeraLineaIncompleta = false;

public:
  size_t write(uint8_t byte) override { return write(&byte, 1); }

  size_t write(const uint8_t* datos, size_t longitud) override {
    Serial.write(datos, longitud);
    for (size_t i = 0; i < longitud; ++i) {
      if (cantidad == CAPACIDAD) {
        primeraLineaIncompleta = historial[inicio] != '\n';
        inicio = (inicio + 1) % CAPACIDAD;
        --cantidad;
      }
      historial[(inicio + cantidad) % CAPACIDAD] = datos[i];
      ++cantidad;
    }
    return longitud;
  }

  String texto() const {
    size_t omitir = 0;
    if (primeraLineaIncompleta) {
      while (omitir < cantidad) {
        const char byte = historial[(inicio + omitir) % CAPACIDAD];
        ++omitir;
        if (byte == '\n') break;
      }
    }
    const size_t desde = (inicio + omitir) % CAPACIDAD;
    const size_t total = cantidad - omitir;
    const size_t primero = min(total, CAPACIDAD - desde);
    String salida;
    salida.reserve(total);
    salida.concat(historial + desde, primero);
    salida.concat(historial, total - primero);
    return salida;
  }
};
