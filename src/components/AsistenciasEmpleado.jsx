import { Link, useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSession } from '../use-session';

const estados = {
  asistencia: { texto: 'Asistencia', signo: '✓', fondo: '#d6f5df', color: '#166534' },
  retraso: { texto: 'Retraso', signo: '!', fondo: '#fff0b5', color: '#754500' },
  falta: { texto: 'Falta', signo: '×', fondo: '#ffe1df', color: '#9b2526' },
  justificada: { texto: 'Falta justificada', signo: 'J', fondo: '#eae4fc', color: '#5b2ca0' },
  sin_alta: { texto: 'Antes del alta', signo: '–', fondo: '#e4e8ef', color: '#475569' },
  descanso: { texto: 'Descanso', signo: '·', fondo: '#f5f7fb', color: '#54647a' },
  pendiente: { texto: 'Pendiente', signo: '…', fondo: '#eaf2ff', color: '#1d4e9e' },
  incompleta: { texto: 'Marcación incompleta', signo: '~', fondo: '#ffebd7', color: '#873b13' },
  permiso: { texto: 'Permiso aprobado', signo: 'P', fondo: '#eae4fc', color: '#5b2ca0' },
  alta_pendiente: { texto: 'Fecha de alta sin confirmar', signo: '?', fondo: '#e4e8ef', color: '#475569' },
  sin_horario: { texto: 'Sin horario disponible', signo: '?', fondo: '#f5f7fb', color: '#54647a' },
};

const dias_semana = ['Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb', 'Dom'];
const meses = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const basicos = ['asistencia', 'retraso', 'falta', 'sin_alta'];
const mes_formato = new Intl.DateTimeFormat('es-MX', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dia_formato = new Intl.DateTimeFormat('es-MX', { dateStyle: 'full', timeZone: 'UTC' });
const precio_formato = new Intl.NumberFormat('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const color_consumos = '#7c3aed';

function mes_contiguo(mes, avance) {
  const fecha = new Date(`${mes}-01T00:00:00Z`);
  fecha.setUTCMonth(fecha.getUTCMonth() + avance);
  return fecha.toISOString().slice(0, 7);
}

function presentacion(estado) {
  return Object.hasOwn(estados, estado) ? estados[estado] : estados.sin_horario;
}

function estado_del_dia(dia) {
  return dia.estado === 'falta' && dia.justificacion === 'aprobada' ? 'justificada' : dia.estado;
}

export default function AsistenciasEmpleado() {
  const { gestionar_catalogo } = useSession();
  const [consulta, set_consulta] = useState({ mes: null });
  const [respuesta, set_respuesta] = useState(null);
  const [seleccion, set_seleccion] = useState(null);
  const [selector_abierto, set_selector_abierto] = useState(false);

  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    gestionar_catalogo({ accion: 'calendario_empleado', ...(consulta.mes ? { mes: consulta.mes } : {}) }, controller.signal)
      .then(datos => {
        if (!controller.signal.aborted) set_respuesta({ consulta, datos });
      })
      .catch(fallo => {
        if (!controller.signal.aborted) set_respuesta({ consulta, error: fallo.message || 'No se pudo cargar el calendario.' });
      });
    return () => controller.abort();
  }, [consulta, gestionar_catalogo]));

  const actual = respuesta?.consulta === consulta ? respuesta : null;
  const datos = actual?.datos;
  const mes_visible = consulta.mes ?? datos?.mes;
  const fecha_mes = mes_visible ? new Date(`${mes_visible}-01T00:00:00Z`) : null;
  const mes_actual = datos?.hoy.slice(0, 7);
  const dia_activo = datos?.dias.find(dia => dia.fecha === (seleccion ?? datos.hoy));
  const desfase = fecha_mes ? (fecha_mes.getUTCDay() + 6) % 7 : 0;
  const semanas = datos ? Math.ceil((desfase + datos.dias.length) / 7) : 0;
  const leyenda = new Set([...basicos, ...(datos?.dias.map(estado_del_dia) ?? [])]);
  const hay_consumos = datos?.dias.some(dia => dia.consumos?.length > 0);

  function navegar(mes) {
    set_selector_abierto(false);
    if (datos && mes === mes_visible) return;
    set_seleccion(null);
    set_consulta({ mes });
  }

  return <View style={styles.tarjeta}>
    <View style={styles.cabecera}>
      <Pressable accessibilityRole="button" accessibilityLabel="Mes anterior"
        disabled={!datos || mes_visible <= '0001-01'}
        onPress={() => navegar(mes_contiguo(mes_visible, -1))} style={styles.flecha}>
        <Text style={[styles.flechaTexto, (!datos || mes_visible <= '0001-01') && styles.inactivo]}>‹</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: selector_abierto }}
        accessibilityLabel={fecha_mes ? `Cambiar mes y año, ${mes_formato.format(fecha_mes)}` : 'Cambiar mes y año'}
        disabled={!datos} onPress={() => set_selector_abierto(abierto => !abierto)} style={styles.selectorBoton}>
        <Text accessibilityLiveRegion="polite" style={styles.mes}>
          {fecha_mes ? mes_formato.format(fecha_mes) : 'Calendario mensual'}
        </Text>
        {datos && <Text style={styles.selectorAyuda}>{selector_abierto ? 'Cerrar selector ▴' : 'Cambiar mes y año ▾'}</Text>}
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Mes siguiente"
        disabled={!datos || mes_visible >= mes_actual}
        onPress={() => navegar(mes_contiguo(mes_visible, 1))} style={styles.flecha}>
        <Text style={[styles.flechaTexto, (!datos || mes_visible >= mes_actual) && styles.inactivo]}>›</Text>
      </Pressable>
    </View>
    {selector_abierto && datos && <SelectorMes visible={mes_visible} actual={mes_actual} onElegir={navegar} />}
    {!actual ? <View style={styles.aviso} accessibilityLiveRegion="polite">
      <ActivityIndicator color="#2563eb" /><Text style={styles.secundario}>Cargando asistencias…</Text>
    </View> : actual.error ? <View style={styles.aviso}>
      <Text accessibilityRole="alert" style={styles.secundario}>{actual.error}</Text>
      <Pressable accessibilityRole="button" onPress={() => navegar(consulta.mes)} style={styles.flecha}>
        <Text style={styles.enlace}>Reintentar</Text>
      </Pressable>
    </View> : <>
      {mes_visible !== mes_actual && <Pressable accessibilityRole="button" onPress={() => navegar(null)} style={styles.hoy}>
        <Text style={styles.enlace}>Ir al mes actual</Text>
      </Pressable>}
      <View style={styles.fila}>
        {dias_semana.map(dia => <Text key={dia} style={styles.diaSemana}>{dia}</Text>)}
      </View>
      {Array.from({ length: semanas }, (_, semana) => <View key={semana} style={styles.fila}>
        {dias_semana.map((nombre, columna) => {
          const dia = datos.dias[semana * 7 + columna - desfase];
          if (!dia) return <View key={nombre} style={styles.hueco} />;
          const estado = presentacion(estado_del_dia(dia));
          const elegido = dia.fecha === dia_activo?.fecha;
          const hoy = dia.fecha === datos.hoy;
          const cantidad = dia.consumos?.length ?? 0;
          const etiqueta_consumos = cantidad ? `, ${cantidad} ${cantidad === 1 ? 'servicio consumido' : 'servicios consumidos'}` : '';
          return <Pressable key={nombre} accessibilityRole="button" accessibilityState={{ selected: elegido }}
            accessibilityLabel={`${dia_formato.format(new Date(dia.fecha))}, ${estado.texto}${hoy ? ', hoy' : ''}${etiqueta_consumos}`}
            onPress={() => set_seleccion(dia.fecha)} style={({ pressed }) => [styles.celda,
              { backgroundColor: estado.fondo }, hoy && styles.celdaHoy, elegido && styles.seleccionada,
              cantidad > 0 && styles.contornoConsumos, pressed && styles.pulsada]}>
            <Text style={[styles.numero, { color: estado.color }, elegido && cantidad > 0 && styles.numeroSeleccionado]}>
              {Number(dia.fecha.slice(-2))}
            </Text>
            <Text accessible={false} style={[styles.signo, { color: estado.color }]}>{estado.signo}</Text>
          </Pressable>;
        })}
      </View>)}
      <View style={styles.leyenda}>
        {[...leyenda].map(clave => {
          const estado = presentacion(clave);
          return <View key={clave} style={styles.itemLeyenda}>
            <Text style={[styles.muestra, { backgroundColor: estado.fondo, color: estado.color }]}>{estado.signo}</Text>
            <Text style={styles.secundario}>{estado.texto}</Text>
          </View>;
        })}
        {hay_consumos && <View style={styles.itemLeyenda}>
          <View style={[styles.muestraConsumos, styles.contornoConsumos]} />
          <Text style={styles.secundario}>Servicios consumidos</Text>
        </View>}
      </View>
      {datos.error_consumos ? <View style={styles.itemLeyenda}>
        <Text accessibilityRole="alert" style={styles.secundario}>{datos.error_consumos}</Text>
        <Pressable accessibilityRole="button" onPress={() => set_consulta({ ...consulta })}>
          <Text style={styles.enlace}>Reintentar</Text>
        </Pressable>
      </View> : null}
      <View style={styles.detalle} accessibilityLiveRegion="polite">
        {dia_activo ? <DetalleDia dia={dia_activo} zona={datos.zona_horaria} />
          : <Text style={styles.secundario}>Selecciona un día para ver sus marcaciones y consumos.</Text>}
      </View>
    </>}
  </View>;
}

function SelectorMes({ visible, actual, onElegir }) {
  const [anio, set_anio] = useState(visible.slice(0, 4));
  const ultimo_anio = Number(actual.slice(0, 4));
  const numero = Number(anio);
  const valido = /^\d{4}$/.test(anio) && numero >= 1 && numero <= ultimo_anio;
  const anterior = valido && numero > 1;
  const siguiente = valido && numero < ultimo_anio;

  function cambiar_anio(avance) {
    set_anio(String(numero + avance).padStart(4, '0'));
  }

  return <View style={styles.selector}>
    <View style={styles.selectorAnio}>
      <Pressable accessibilityRole="button" accessibilityLabel="Año anterior" disabled={!anterior}
        onPress={() => cambiar_anio(-1)} style={[styles.flecha, !anterior && styles.inactivo]}>
        <Text style={styles.flechaTexto}>‹</Text>
      </Pressable>
      <TextInput accessibilityLabel="Año" value={anio} inputMode="numeric" maxLength={4}
        onChangeText={valor => set_anio(valor.replace(/\D/g, ''))} selectTextOnFocus style={styles.anioInput} />
      <Pressable accessibilityRole="button" accessibilityLabel="Año siguiente" disabled={!siguiente}
        onPress={() => cambiar_anio(1)} style={[styles.flecha, !siguiente && styles.inactivo]}>
        <Text style={styles.flechaTexto}>›</Text>
      </Pressable>
    </View>
    {!valido && <Text accessibilityLiveRegion="polite" style={styles.selectorAyuda}>
      Escribe un año de cuatro dígitos entre 0001 y {ultimo_anio}.
    </Text>}
    {[0, 3, 6, 9].map(inicio => <View key={inicio} style={styles.fila}>
      {meses.slice(inicio, inicio + 3).map((nombre, posicion) => {
        const destino = `${anio}-${String(inicio + posicion + 1).padStart(2, '0')}`;
        const deshabilitado = !valido || destino > actual;
        const elegido = destino === visible;
        return <Pressable key={nombre} accessibilityRole="button"
          accessibilityLabel={valido ? mes_formato.format(new Date(`${destino}-01T00:00:00Z`)) : nombre}
          accessibilityState={{ selected: elegido, disabled: deshabilitado }} disabled={deshabilitado}
          onPress={() => onElegir(destino)} style={({ pressed }) => [styles.opcionMes,
            elegido && styles.seleccionada, deshabilitado && styles.inactivo, pressed && styles.pulsada]}>
          <Text style={styles.enlace}>{nombre}</Text>
        </Pressable>;
      })}
    </View>)}
  </View>;
}

function DetalleDia({ dia, zona }) {
  const estado = presentacion(estado_del_dia(dia));
  const hora = new Intl.DateTimeFormat('es-MX', { timeStyle: 'short', timeZone: zona, hourCycle: 'h23' });
  const fecha = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: zona });
  const jornada = dia.fecha.split('-');
  return <>
    <Text style={styles.tituloDetalle}>{dia_formato.format(new Date(dia.fecha))}</Text>
    <Text style={[styles.etiquetaEstado, { color: estado.color, backgroundColor: estado.fondo }]}>{estado.texto}</Text>
    {dia.marcaciones.map((marca, indice) => {
      const instante = new Date(marca.fecha_hora);
      const partes = fecha.formatToParts(instante);
      const otra_fecha = ['year', 'month', 'day'].some((tipo, i) => partes.find(p => p.type === tipo)?.value !== jornada[i]);
      return <View key={`${marca.tipo}-${marca.fecha_hora}-${indice}`} style={styles.marcacion}>
        <Text style={styles.secundario}>{marca.tipo === 'entrada' ? 'Entrada' : 'Salida'}{marca.retardo ? ' con retraso' : ''}</Text>
        <Text style={styles.hora}>{hora.format(instante)}{otra_fecha ? ` · ${fecha.format(instante)}` : ''}</Text>
      </View>;
    })}
    {dia.justificacion && <Text style={styles.secundario}>Justificación {dia.justificacion}</Text>}
    {(dia.estado === 'falta' || dia.justificacion) && <Link href={{ pathname: '/solicitudes', params: { fecha_falta: dia.fecha } }} asChild>
      <Pressable accessibilityRole="link" style={styles.justificar}>
        <Text style={styles.enlace}>{dia.justificacion ? 'Ver solicitud' : 'Solicitar justificación'}</Text>
      </Pressable>
    </Link>}
    {dia.consumos?.length > 0 && <View style={styles.detalleConsumos}>
      <Text accessibilityRole="header" style={styles.tituloDetalle}>Servicios consumidos</Text>
      {dia.consumos.map(consumo => <View key={consumo.id} style={styles.marcacion}>
        <View style={styles.datosConsumo}>
          <Text style={styles.tituloDetalle}>{consumo.nombre_servicio}</Text>
          <Text style={styles.secundario}>
            {consumo.hora?.replace(/^(\d{2}:\d{2}):00(?:\.0+)?$/, '$1') || 'Sin hora registrada'}
          </Text>
        </View>
        <Text style={styles.hora}>{consumo.precio_aplicado === null
          ? 'Sin precio registrado' : `Precio aplicado ${precio_formato.format(consumo.precio_aplicado)}`}</Text>
      </View>)}
    </View>}
  </>;
}

const styles = StyleSheet.create({
  tarjeta: { width: '100%', maxWidth: 720, padding: 14, backgroundColor: '#fff', borderRadius: 20, borderWidth: 1, borderColor: '#e3eafa', gap: 6 },
  cabecera: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 4 },
  mes: { color: '#142745', textAlign: 'center', fontSize: 18, fontWeight: '800' },
  selectorBoton: { flex: 1, minHeight: 44, justifyContent: 'center', gap: 2, paddingVertical: 4 },
  selectorAyuda: { color: '#2458c0', textAlign: 'center', fontSize: 12, fontWeight: '600' },
  selector: { padding: 10, marginBottom: 6, gap: 5, backgroundColor: '#f5f8ff', borderRadius: 12 },
  selectorAnio: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginBottom: 4 },
  anioInput: { width: 84, minHeight: 44, borderWidth: 1, borderColor: '#a6b9da', borderRadius: 10,
    backgroundColor: '#fff', color: '#142745', textAlign: 'center', fontSize: 17, fontWeight: '700' },
  opcionMes: { flex: 1, minWidth: 0, minHeight: 44, backgroundColor: '#fff', borderRadius: 8, borderWidth: 2,
    borderColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  flecha: { minWidth: 44, minHeight: 44, borderRadius: 10, backgroundColor: '#edf4ff', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  flechaTexto: { fontSize: 27, color: '#2458c0' },
  inactivo: { color: '#64748b', opacity: 0.55 },
  enlace: { color: '#2458c0', fontWeight: '700', padding: 6 },
  hoy: { alignSelf: 'center', paddingVertical: 4 },
  aviso: { minHeight: 140, alignItems: 'center', justifyContent: 'center', gap: 12 },
  fila: { flexDirection: 'row', gap: 4 },
  diaSemana: { flex: 1, minWidth: 0, textAlign: 'center', color: '#54647a', fontSize: 11, fontWeight: '700', paddingVertical: 6 },
  hueco: { flex: 1, minWidth: 0 },
  celda: { flex: 1, minWidth: 0, minHeight: 48, borderWidth: 2, borderColor: 'transparent', borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  celdaHoy: { borderColor: '#749ee6' },
  seleccionada: { borderColor: '#2458c0' },
  contornoConsumos: { borderColor: color_consumos },
  pulsada: { opacity: 0.72 },
  numero: { fontSize: 14, fontWeight: '800' },
  numeroSeleccionado: { textDecorationLine: 'underline' },
  signo: { fontSize: 12, fontWeight: '700' },
  leyenda: { flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 8, marginVertical: 12 },
  itemLeyenda: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  muestra: { minWidth: 22, textAlign: 'center', borderRadius: 5, padding: 2, fontWeight: '700' },
  muestraConsumos: { width: 22, height: 20, borderRadius: 5, borderWidth: 2 },
  secundario: { color: '#475569', fontSize: 12 },
  detalle: { borderTopWidth: 1, borderColor: '#e3eafa', paddingTop: 12, gap: 7 },
  detalleConsumos: { borderTopWidth: 1, borderColor: '#e3eafa', marginTop: 5, paddingTop: 10, gap: 9 },
  datosConsumo: { flexShrink: 1, gap: 3 },
  tituloDetalle: { fontSize: 15, color: '#142745', fontWeight: '700' },
  etiquetaEstado: { alignSelf: 'flex-start', borderRadius: 8, paddingVertical: 5, paddingHorizontal: 8, fontSize: 12, fontWeight: '700' },
  marcacion: { flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 },
  hora: { fontSize: 12, color: '#142745', fontWeight: '700' },
  justificar: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 8,
    borderRadius: 10, backgroundColor: '#edf4ff' },
});
