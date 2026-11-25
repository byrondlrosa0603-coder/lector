import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useSession } from '../use-session';

const filtros_iniciales = { nombre: '', numero: '', fecha: '' };
const estados = {
  valida: ['Válida', '#176248', '#e6f6ee'],
  retardo: ['Retardo', '#805215', '#fff2db'],
  salida_anticipada: ['Salida anticipada', '#805215', '#fff2db'],
  duplicada: ['Duplicada', '#805215', '#fff2db'],
  fuera_horario: ['Fuera de horario', '#942e3e', '#fdecef'],
};

export default function AsistenciasAdmin() {
  const { gestionar_catalogo } = useSession();
  const { width, fontScale } = useWindowDimensions();
  const tabla = Platform.OS === 'web' && width >= 1050 && fontScale <= 1.2;
  const [filtros, set_filtros] = useState(filtros_iniciales);
  const [consulta, set_consulta] = useState({ filtros: {}, antes_de: null });
  const [registros, set_registros] = useState([]);
  const [siguiente, set_siguiente] = useState(null);
  const [zona, set_zona] = useState('America/Mexico_City');
  const [cargando, set_cargando] = useState(true);
  const [error, set_error] = useState('');
  const [error_filtro, set_error_filtro] = useState('');

  const fecha_hora = useMemo(() => new Intl.DateTimeFormat('es-MX', {
    timeZone: zona, day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }), [zona]);

  useEffect(() => {
    const controller = new AbortController();
    const { filtros, antes_de } = consulta;
    set_cargando(true);
    set_error('');
    if (!antes_de) {
      set_registros([]);
      set_siguiente(null);
    }
    gestionar_catalogo({
      accion: 'listar_asistencias', ...filtros, ...(antes_de ? { antes_de } : {}),
    }, controller.signal).then((data) => {
      if (controller.signal.aborted) return;
      set_registros(previos => antes_de ? [...previos, ...data.registros] : data.registros);
      set_siguiente(data.siguiente);
      set_zona(data.zona_horaria);
    }).catch((fallo) => {
      if (!controller.signal.aborted) set_error(fallo.message || 'No se pudieron cargar las asistencias.');
    }).finally(() => {
      if (!controller.signal.aborted) set_cargando(false);
    });
    return () => controller.abort();
  }, [consulta, gestionar_catalogo]);

  function actualizar(campo, valor) {
    set_error_filtro('');
    set_filtros(actuales => ({ ...actuales, [campo]: valor }));
  }

  function buscar() {
    const nombre = filtros.nombre.trim();
    const numero_escrito = filtros.numero.trim();
    const numero = Number(numero_escrito);
    const fecha = filtros.fecha;
    if (numero_escrito && (!/^\d+$/.test(numero_escrito) || numero < 1 || numero > 2147483647)) {
      set_error_filtro('Escribe un número de empleado válido.');
      return;
    }
    if (fecha && (!/^\d{4}-\d{2}-\d{2}$/.test(fecha) || fecha.startsWith('0000') ||
        !Number.isFinite(Date.parse(fecha)) || new Date(fecha).toISOString().slice(0, 10) !== fecha)) {
      set_error_filtro('Escribe una fecha válida en formato AAAA-MM-DD.');
      return;
    }
    set_error_filtro('');
    set_consulta({
      filtros: { ...(nombre ? { nombre } : {}), ...(numero ? { id_empleado: numero } : {}), ...(fecha ? { fecha } : {}) },
      antes_de: null,
    });
  }

  function limpiar() {
    set_filtros(filtros_iniciales);
    set_error_filtro('');
    set_consulta({ filtros: {}, antes_de: null });
  }

  return <View style={styles.contenido}>
    <View style={styles.filtros}>
      <View style={styles.campos}>
        <View style={[styles.campo, styles.campoNombre]}>
          <Text style={styles.etiqueta}>Nombre</Text>
          <TextInput accessibilityLabel="Nombre" value={filtros.nombre} maxLength={120}
            placeholder="Nombre o apellido" placeholderTextColor="#64748b"
            onChangeText={valor => actualizar('nombre', valor)} onSubmitEditing={buscar} style={styles.input} />
        </View>
        <View style={styles.campo}>
          <Text style={styles.etiqueta}>Número de empleado</Text>
          <TextInput accessibilityLabel="Número de empleado" value={filtros.numero} inputMode="numeric"
            placeholder="Ej. 102" placeholderTextColor="#64748b" maxLength={10}
            onChangeText={valor => actualizar('numero', valor)}
            onSubmitEditing={buscar} style={styles.input} />
        </View>
        <View style={styles.campo}>
          <Text style={styles.etiqueta}>Fecha</Text>
          {Platform.OS === 'web' ? <input type="date" aria-label="Fecha" value={filtros.fecha}
            onChange={evento => actualizar('fecha', evento.target.value)}
            onKeyDown={evento => { if (evento.key === 'Enter') buscar(); }} style={fecha_web} />
            : <TextInput accessibilityLabel="Fecha (año, mes, día)" value={filtros.fecha} inputMode="numeric"
              placeholder="AAAA-MM-DD" placeholderTextColor="#64748b" maxLength={10}
              onChangeText={valor => actualizar('fecha', valor.replace(/\D/g, '').slice(0, 8).replace(/^(\d{4})(\d)/, '$1-$2').replace(/^(\d{4}-\d{2})(\d)/, '$1-$2'))}
              onSubmitEditing={buscar} style={styles.input} />}
        </View>
      </View>
      {error_filtro ? <Text accessibilityRole="alert" style={styles.errorTexto}>{error_filtro}</Text> : null}
      <View style={styles.acciones}>
        <Boton titulo="Buscar" onPress={buscar} principal />
        <Boton titulo="Limpiar filtros" onPress={limpiar} />
      </View>
    </View>

    <View style={styles.lista}>
      {tabla && registros.length > 0 && <View style={styles.cabecera}>
        <Text style={[styles.columnaEmpleado, styles.etiqueta]}>Empleado</Text>
        <Text style={[styles.columnaFecha, styles.etiqueta]}>Fecha y hora</Text>
        <Text style={[styles.columnaTipo, styles.etiqueta]}>Tipo</Text>
        <Text style={[styles.columnaPeriodo, styles.etiqueta]}>Periodo</Text>
        <Text style={[styles.columnaEstado, styles.etiqueta]}>Resultado</Text>
      </View>}
      {registros.map(registro => <Registro key={registro.id} registro={registro} tabla={tabla} fecha_hora={fecha_hora} />)}
      {cargando && <View style={styles.aviso}>
        <ActivityIndicator color="#2563eb" />
        <Text accessibilityLiveRegion="polite" style={styles.detalle}>Cargando asistencias…</Text>
      </View>}
      {!cargando && error ? <View style={styles.aviso}>
        <Text accessibilityRole="alert" style={styles.errorTexto}>{error}</Text>
        {!registros.length && <Boton titulo="Reintentar" onPress={() => set_consulta({ ...consulta })} />}
      </View> : null}
      {!cargando && !error && registros.length === 0 && <View style={styles.aviso}>
        <Text accessibilityLiveRegion="polite" style={styles.detalle}>No hay asistencias para esta búsqueda.</Text>
      </View>}
      {registros.length > 0 && <View style={styles.pie}>
        <Text accessibilityLiveRegion="polite" style={styles.detalle}>
          {registros.length} {registros.length === 1 ? 'registro' : 'registros'} · {zona === 'America/Mexico_City' ? 'Hora de Ciudad de México' : zona}
        </Text>
        {siguiente && <Boton titulo="Cargar más" desactivado={cargando}
          onPress={() => set_consulta({ filtros: consulta.filtros, antes_de: siguiente })} />}
      </View>}
    </View>
  </View>;
}

function Boton({ titulo, onPress, principal = false, desactivado = false }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled: desactivado }} disabled={desactivado}
    onPress={onPress} style={({ pressed }) => [styles.boton, principal && styles.botonPrincipal, (pressed || desactivado) && styles.atenuado]}>
    <Text style={[styles.botonTexto, principal && styles.botonTextoPrincipal]}>{titulo}</Text>
  </Pressable>;
}

function Registro({ registro, tabla, fecha_hora }) {
  const tipo = registro.tipo === 'entrada' ? 'Entrada' : 'Salida';
  const resultado = registro.resultado ?? registro.estado;
  const [etiqueta, texto, fondo] = estados[resultado] ?? [resultado || '—', '#475569', '#f1f5f9'];
  const resultado_visible = registro.resultado === 'valida' ? `${tipo} correcta` : etiqueta;
  const fecha = fecha_hora.format(new Date(registro.fecha_hora));
  const detalles = <>
    <Text style={[styles.tipo, tabla && styles.columnaTipo]}>{tipo}</Text>
    <Text style={[styles.detalle, tabla && styles.columnaPeriodo]}>
      {tabla ? registro.periodo_horario ?? '—' : `Periodo ${registro.periodo_horario ?? '—'}`}
    </Text>
    <View style={tabla && styles.columnaEstado}>
      <Text style={[styles.estado, { color: texto, backgroundColor: fondo }]}>{resultado_visible}</Text>
    </View>
  </>;
  return <View style={[styles.fila, tabla && styles.filaTabla]}>
    <View style={tabla && styles.columnaEmpleado}>
      <Text style={styles.nombre}>{registro.nombre_empleado}</Text>
      <Text style={styles.detalle}>Empleado #{registro.id_empleado}</Text>
    </View>
    <Text style={[styles.detalle, tabla && styles.columnaFecha]}>{fecha}</Text>
    {tabla ? detalles : <View style={styles.detallesMovil}>{detalles}</View>}
  </View>;
}

const fecha_web = {
  color: '#142745', backgroundColor: '#fff', border: '1px solid #c6d3e7',
  borderRadius: 10, fontFamily: 'inherit', fontSize: 14, padding: '0 12px',
  height: 44, width: '100%', boxSizing: 'border-box',
};

const styles = StyleSheet.create({
  contenido: { gap: 20 },
  filtros: { padding: 18, gap: 14, backgroundColor: '#fff', borderWidth: 1, borderColor: '#e3eafa', borderRadius: 18 },
  campos: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  campo: { flexGrow: 1, flexShrink: 1, flexBasis: 155, minWidth: 0, gap: 7 },
  campoNombre: { flexBasis: 220 },
  etiqueta: { color: '#33435c', fontSize: 13, fontWeight: '700' },
  input: { minHeight: 44, color: '#142745', backgroundColor: '#fff', borderWidth: 1, borderColor: '#c6d3e7', borderRadius: 10, paddingHorizontal: 12, fontSize: 14 },
  acciones: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, alignItems: 'center' },
  boton: { minHeight: 44, paddingHorizontal: 15, borderRadius: 10, backgroundColor: '#edf4ff', alignItems: 'center', justifyContent: 'center' },
  botonPrincipal: { backgroundColor: '#2563eb' },
  botonTexto: { color: '#1d4ed8', fontSize: 13, fontWeight: '700' },
  botonTextoPrincipal: { color: '#fff' },
  atenuado: { opacity: 0.62 },
  lista: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#e3eafa', borderRadius: 18, overflow: 'hidden' },
  cabecera: { flexDirection: 'row', gap: 12, backgroundColor: '#edf4ff', paddingHorizontal: 18, paddingVertical: 13 },
  fila: { borderBottomWidth: 1, borderBottomColor: '#edf1f7', padding: 18, gap: 8 },
  filaTabla: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  columnaEmpleado: { flex: 2.1, minWidth: 0 },
  columnaFecha: { flex: 1.8, minWidth: 0 },
  columnaTipo: { flex: 1, minWidth: 0 },
  columnaPeriodo: { flex: 0.75, minWidth: 0 },
  columnaEstado: { flex: 1.3, minWidth: 0 },
  detallesMovil: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginTop: 3 },
  nombre: { color: '#142745', fontWeight: '700', fontSize: 14 },
  detalle: { color: '#51627a', fontSize: 13, lineHeight: 20 },
  tipo: { color: '#33435c', fontSize: 13, fontWeight: '600' },
  estado: { alignSelf: 'flex-start', borderRadius: 20, paddingHorizontal: 9, paddingVertical: 4, fontSize: 12, fontWeight: '600' },
  aviso: { alignItems: 'flex-start', gap: 9, padding: 18 },
  errorTexto: { color: '#a61b30', fontSize: 13, lineHeight: 20 },
  pie: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 18, paddingVertical: 12 },
});
