#pragma once

static const char PAGINA_MONITOR[] PROGMEM = R"monitor(<!doctype html>
<html lang="es">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Monitor del ESP32</title>
<style>
  * { box-sizing: border-box }
  body { margin: 0; background: #eff4f3; color: #183633; font: 1rem/1.5 Inter, system-ui, sans-serif }
  main { max-width: 60rem; margin: auto; padding: clamp(1rem,4vw,3.5rem) 1.25rem }
  header, .modo { display: flex; align-items: center; justify-content: space-between; gap: 1rem; flex-wrap: wrap }
  h1 { font-size: clamp(1.7rem,4vw,2.5rem); letter-spacing: -.045em; margin: 0 }
  h2 { margin: 0; font-size: 1rem; font-weight: 600 }
  #conexion { margin: 0; font-size: .95rem; color: #525e5c }
  #conexion[data-vivo="si"] { color: #066445 }
  .modo { background: white; border: 1px solid #c9d9d5; border-radius: 1rem; margin: 1.5rem 0; padding: 1.25rem 1.5rem; justify-content: flex-start }
  #letra { background: #d8ede6; color: #124f42; font: bold 2.4rem/1.6 ui-monospace, monospace; min-width: 4rem; text-align: center; border-radius: .55rem }
  #nombre { font-size: 1.4rem; margin: .1rem 0 0 }
  .consola { background: #102b2b; color: #e2f1ec; padding: 1.25rem 1.5rem; border-radius: 1rem }
  pre { font: .95rem/1.65 ui-monospace, Consolas, monospace; border-top: 1px solid #395050; padding-top: 1rem; margin: 1rem 0 0; height: clamp(15rem,48vh,32rem); overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere }
</style>
<main>
  <header><h1>Monitor del ESP32</h1><p id="conexion" role="status">Conectando…</p></header>
  <section class="modo"><span id="letra">—</span><div><h2 id="etiqueta">Modo actual</h2><p id="nombre">Esperando al lector</p></div></section>
  <section class="consola"><h2>Monitor serie</h2><pre id="registro" tabindex="0" aria-label="Mensajes recientes del lector"></pre></section>
</main>
<script>
  const clave = location.hash.slice(1);
  const conexion = document.getElementById('conexion');
  const letra = document.getElementById('letra');
  const nombre = document.getElementById('nombre');
  const etiqueta = document.getElementById('etiqueta');
  const registro = document.getElementById('registro');

  async function actualizar() {
    const control = new AbortController();
    const limite = setTimeout(() => control.abort(), 5000);
    try {
      const respuesta = await fetch('/monitor', {
        headers: { Authorization: 'Bearer ' + clave }, cache: 'no-store', signal: control.signal
      });
      if (respuesta.status === 403) {
        conexion.textContent = 'Abre el enlace «Monitor web» del monitor serie de Arduino.';
        conexion.dataset.vivo = 'no';
        etiqueta.textContent = 'Último modo recibido';
        return;
      }
      if (!respuesta.ok) throw new Error();
      const mensajes = await respuesta.text();
      const seguir = registro.scrollHeight - registro.scrollTop - registro.clientHeight < 10;
      if (registro.textContent !== mensajes) {
        registro.textContent = mensajes;
        if (seguir) registro.scrollTop = registro.scrollHeight;
      }
      letra.textContent = respuesta.headers.get('X-Modo');
      nombre.textContent = respuesta.headers.get('X-Nombre-Modo');
      etiqueta.textContent = 'Modo actual';
      conexion.textContent = 'En línea';
      conexion.dataset.vivo = 'si';
    } catch {
      etiqueta.textContent = 'Último modo recibido';
      conexion.textContent = 'Sin respuesta del lector · Reintentando…';
      conexion.dataset.vivo = 'no';
    } finally {
      clearTimeout(limite);
    }
    setTimeout(actualizar, 1500);
  }
  window.addEventListener('hashchange', () => location.reload());
  if (/^[a-f0-9]{32}$/.test(clave)) actualizar();
  else conexion.textContent = 'Abre el enlace «Monitor web» del monitor serie de Arduino.';
</script>
</html>)monitor";
