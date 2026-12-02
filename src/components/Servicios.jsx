import { useEffect, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { es_fecha_iso, listar_catalogo_completo } from '../services/login';
import { useSession } from '../use-session';
import { ListaCatalogo } from './Catalogos';

const catalogo = { catalogo: 'servicios', titulo: 'Catálogo', singular: 'servicio' };
const vistas = ['Catálogo', 'Servicios consumidos'];
const filtros_iniciales = { empleado: null, servicio: null, fecha_desde: '', fecha_hasta: '' };
const carga_inicial = { registros: [], siguiente: null, cargando: true, error: '' };
const fecha_formato = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeZone: 'UTC' });
const precio_formato = new Intl.NumberFormat('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const columnas = [
  ['Empleado', 2], ['Servicio', 1.6], ['Fecha', 1.2], ['Hora', 0.85], ['Precio aplicado', 1],
];

export default function Servicios() {
  const [vista, set_vista] = useState(vistas[0]);

  return <View style={styles.contenido}>
    <View style={styles.selector} accessibilityLabel="Vistas de Servicios">
      {vistas.map(opcion => <Boton key={opcion} titulo={opcion} seleccionado={vista === opcion}
        onPress={() => set_vista(opcion)} />)}
    </View>
    {vista === vistas[0] ? <ListaCatalogo modulo={catalogo} /> : <ServiciosConsumidos />}
  </View>;
}

function ServiciosConsumidos() {
  const { gestionar_catalogo } = useSession();
  const { width, fontScale } = useWindowDimensions();
  const tabla = Platform.OS === 'web' && width >= 1000 && fontScale <= 1.2;
  const [filtros, set_filtros] = useState(filtros_iniciales);
  const [error_filtro, set_error_filtro] = useState('');
  const [pagina, set_pagina] = useState(() => ({ ...carga_inicial, consulta: { filtros: {}, antes_de: null } }));
  const [opciones, set_opciones] = useState(null);
  const [intento_opciones, set_intento_opciones] = useState(0);
  const { consulta, registros, siguiente, cargando, error } = pagina;

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      listar_catalogo_completo(gestionar_catalogo, 'empleados', controller.signal),
      listar_catalogo_completo(gestionar_catalogo, 'servicios', controller.signal),
    ]).then(([empleados, servicios]) => {
      if (controller.signal.aborted) return;
      set_opciones({
        empleados: empleados.map(({ id, nombre, apellido }) => ({ id, nombre: [nombre, apellido].filter(Boolean).join(' ') })),
        servicios: servicios.map(({ id, nombre }) => ({ id, nombre })),
      });
    }).catch(fallo => {
      if (!controller.signal.aborted) set_opciones({ error: fallo.message || 'No se pudieron cargar los filtros de empleado y servicio.' });
    });
    return () => controller.abort();
  }, [gestionar_catalogo, intento_opciones]);

  useEffect(() => {
    const controller = new AbortController();
    const { filtros, antes_de } = consulta;
    gestionar_catalogo({
      accion: 'listar_servicios_consumidos', ...filtros, ...(antes_de ? { antes_de } : {}),
    }, controller.signal).then(datos => {
      if (controller.signal.aborted) return;
      set_pagina(actual => actual.consulta !== consulta ? actual : {
        ...actual,
        registros: antes_de ? [...actual.registros, ...datos.registros] : datos.registros,
        siguiente: datos.siguiente, cargando: false, error: '',
      });
    }).catch(fallo => {
      if (!controller.signal.aborted) {
        set_pagina(actual => actual.consulta !== consulta ? actual : {
          ...actual, cargando: false, error: fallo.message || 'No se pudieron cargar los consumos.',
        });
      }
    });
    return () => controller.abort();
  }, [consulta, gestionar_catalogo]);

  function cargar(filtros, antes_de = null) {
    set_pagina(actual => ({
      registros: antes_de ? actual.registros : [],
      siguiente: null, cargando: true, error: '', consulta: { filtros, antes_de },
    }));
  }

  function actualizar(campo, valor) {
    set_error_filtro('');
    set_filtros(actual => ({ ...actual, [campo]: valor }));
  }

  function buscar() {
    const { empleado, servicio, fecha_desde, fecha_hasta } = filtros;
    if ([fecha_desde, fecha_hasta].some(fecha => fecha && !es_fecha_iso(fecha))) {
      set_error_filtro('Escribe fechas válidas en formato AAAA-MM-DD.');
      return;
    }
    if (fecha_desde && fecha_hasta && fecha_desde > fecha_hasta) {
      set_error_filtro('La fecha inicial debe ser anterior o igual a la final.');
      return;
    }
    cargar({
      ...(empleado ? { id_empleado: empleado.id } : {}),
      ...(servicio ? { id_servicio: servicio.id } : {}),
      ...(fecha_desde ? { fecha_desde } : {}),
      ...(fecha_hasta ? { fecha_hasta } : {}),
    });
  }

  return <View style={styles.contenido}>
    <View style={styles.filtros}>
      <View style={styles.campos}>
        <Selector etiqueta="Empleado" todos="Todos los empleados" opcion={filtros.empleado} opciones={opciones?.empleados}
          onChange={opcion => actualizar('empleado', opcion)} />
        <Selector etiqueta="Servicio" todos="Todos los servicios" opcion={filtros.servicio} opciones={opciones?.servicios}
          onChange={opcion => actualizar('servicio', opcion)} />
        <CampoFecha etiqueta="Desde" valor={filtros.fecha_desde} onChange={valor => actualizar('fecha_desde', valor)} />
        <CampoFecha etiqueta="Hasta" valor={filtros.fecha_hasta} onChange={valor => actualizar('fecha_hasta', valor)} />
      </View>
      {opciones === null && <Text accessibilityLiveRegion="polite" style={styles.detalle}>Cargando empleados y servicios…</Text>}
      {opciones?.error && <View style={styles.acciones}>
        <Text accessibilityRole="alert" style={styles.error}>{opciones.error}</Text>
        <Boton titulo="Reintentar opciones" onPress={() => { set_opciones(null); set_intento_opciones(actual => actual + 1); }} />
      </View>}
      {error_filtro ? <Text accessibilityRole="alert" style={styles.error}>{error_filtro}</Text> : null}
      <View style={styles.acciones}>
        <Boton titulo="Aplicar filtros" principal onPress={buscar} />
        <Boton titulo="Limpiar filtros" onPress={() => { set_filtros(filtros_iniciales); set_error_filtro(''); cargar({}); }} />
      </View>
    </View>

    <View style={styles.lista}>
      {registros.length > 0 && <View role={tabla ? 'table' : undefined} accessibilityLabel="Servicios consumidos">
        {tabla && <View role="row" style={[styles.fila, styles.filaTabla, styles.cabecera]}>
          {columnas.map(([etiqueta, flex]) => <Text key={etiqueta} role="columnheader"
            style={[styles.celda, styles.etiqueta, { flex }]}>{etiqueta}</Text>)}
        </View>}
        {registros.map(registro => <FilaConsumo key={registro.id} registro={registro} tabla={tabla} />)}
      </View>}
      {cargando && <View style={styles.pie}>
        <ActivityIndicator color="#2563eb" />
        <Text accessibilityLiveRegion="polite" style={styles.detalle}>Cargando servicios consumidos…</Text>
      </View>}
      {error ? <View style={styles.pie}>
        <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
        <Boton titulo="Reintentar consulta" onPress={() => cargar(consulta.filtros, consulta.antes_de)} />
      </View> : null}
      {!cargando && !error && (registros.length > 0 ? <View style={styles.pie}>
        <Text accessibilityLiveRegion="polite" style={styles.detalle}>
          {registros.length} {registros.length === 1 ? 'consumo mostrado' : 'consumos mostrados'}
        </Text>
        {siguiente && <Boton titulo="Cargar más" onPress={() => cargar(consulta.filtros, siguiente)} />}
      </View> : <View style={styles.pie}>
        <Text accessibilityLiveRegion="polite" style={styles.detalle}>No hay consumos para los filtros seleccionados.</Text>
      </View>)}
    </View>
  </View>;
}

function texto_busqueda(texto) {
  return texto.trim().normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es-MX');
}

function Selector({ etiqueta, todos, opcion, opciones, onChange }) {
  const [abierto, set_abierto] = useState(false);
  const [texto, set_texto] = useState('');
  const filtro = texto_busqueda(texto);
  const visibles = abierto ? (opciones ?? []).filter(({ id, nombre }) =>
    texto_busqueda(nombre).includes(filtro) || String(id).includes(filtro)) : [];
  const cerrar = () => set_abierto(false);
  function elegir(valor) {
    onChange(valor);
    cerrar();
  }
  return <View style={[styles.campo, styles.campoSelector]}>
    <Text style={styles.etiqueta}>{etiqueta}</Text>
    <Pressable accessibilityRole="button" accessibilityLabel={`${etiqueta}: ${opcion?.nombre ?? todos}`}
      accessibilityState={{ expanded: abierto, disabled: !opciones }} disabled={!opciones}
      style={[styles.input, styles.selectorInput, !opciones && styles.atenuado]}
      onPress={() => { set_texto(''); set_abierto(true); }}>
      <Text style={styles.selectorTexto} numberOfLines={1}>{opcion?.nombre ?? todos}</Text>
      <Text style={styles.detalle} accessible={false}>▾</Text>
    </Pressable>
    {abierto && <Modal transparent visible onRequestClose={cerrar} animationType="fade">
      <View style={styles.overlay}>
        <View style={styles.dialogo} accessibilityViewIsModal>
          <View style={styles.acciones}>
            <Text accessibilityRole="header" style={[styles.titulo, styles.selectorTexto]}>{etiqueta}</Text>
            <Boton titulo="Cerrar" onPress={cerrar} />
          </View>
          <TextInput autoFocus={Platform.OS === 'web'} accessibilityLabel={`Buscar ${etiqueta.toLowerCase()}`}
            value={texto} onChangeText={set_texto} placeholder="Nombre o ID" placeholderTextColor="#64748b" style={styles.input} />
          <Boton titulo={todos} seleccionado={opcion === null} onPress={() => elegir(null)} />
          <FlatList style={styles.opciones} keyboardShouldPersistTaps="handled" data={visibles}
            keyExtractor={item => String(item.id)} ItemSeparatorComponent={Separador}
            ListEmptyComponent={<Text style={styles.detalle}>No hay coincidencias.</Text>}
            renderItem={({ item }) => <Boton titulo={`${item.nombre} · #${item.id}`} seleccionado={opcion?.id === item.id}
              onPress={() => elegir(item)} />} />
        </View>
      </View>
    </Modal>}
  </View>;
}

function Separador() {
  return <View style={styles.separador} />;
}

function CampoFecha({ etiqueta, valor, onChange }) {
  return <View style={styles.campo}>
    <Text style={styles.etiqueta}>{etiqueta}</Text>
    {Platform.OS === 'web' ? <input type="date" aria-label={etiqueta} value={valor}
      onChange={evento => onChange(evento.target.value)} style={fecha_web} />
      : <TextInput accessibilityLabel={`${etiqueta} (año, mes, día)`} value={valor} inputMode="numeric"
        placeholder="AAAA-MM-DD" placeholderTextColor="#64748b" maxLength={10} style={styles.input}
        onChangeText={texto => onChange(texto.replace(/\D/g, '').slice(0, 8)
          .replace(/^(\d{4})(\d)/, '$1-$2').replace(/^(\d{4}-\d{2})(\d)/, '$1-$2'))} />}
  </View>;
}

function FilaConsumo({ registro, tabla }) {
  const valores = [
    registro.nombre_empleado, registro.nombre_servicio, fecha_formato.format(new Date(registro.fecha)),
    registro.hora?.replace(/^(\d{2}:\d{2}):00(?:\.0+)?$/, '$1') ?? '—',
    registro.precio_aplicado === null ? '—' : precio_formato.format(registro.precio_aplicado),
  ];
  return <View role={tabla ? 'row' : undefined} style={[styles.fila, tabla && styles.filaTabla]}>
    {columnas.map(([etiqueta, flex], indice) => <View key={etiqueta} role={tabla ? 'cell' : undefined}
      style={[styles.celda, tabla ? { flex } : styles.celdaMovil]}>
      {!tabla && <Text style={styles.etiqueta}>{etiqueta}</Text>}
      <Text style={indice < 2 ? styles.nombre : styles.detalle}>{valores[indice]}</Text>
      {indice === 0 && <Text style={styles.detalle}>#{registro.id_empleado}</Text>}
    </View>)}
  </View>;
}

function Boton({ titulo, onPress, principal, seleccionado }) {
  const destacado = principal || seleccionado;
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: seleccionado }}
    onPress={onPress} style={({ pressed }) => [styles.boton, destacado && styles.principal, pressed && styles.atenuado]}>
    <Text style={[styles.botonTexto, destacado && styles.blanco]}>{titulo}</Text>
  </Pressable>;
}

const fecha_web = {
  width: '100%', height: 44, minWidth: 0, boxSizing: 'border-box', font: 'inherit', padding: '0 10px',
  color: '#142745', background: '#fff', border: '1px solid #c6d3e7', borderRadius: 10,
};

const styles = StyleSheet.create({
  contenido: { gap: 16 },
  selector: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignSelf: 'flex-start' },
  filtros: { padding: 16, gap: 14, backgroundColor: '#fff', borderWidth: 1, borderColor: '#e3eafa', borderRadius: 18 },
  campos: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 12 },
  campo: { flexGrow: 1, flexBasis: 135, minWidth: 0, gap: 6 },
  campoSelector: { flexBasis: 175 },
  etiqueta: { color: '#33435c', fontSize: 13, fontWeight: '700' },
  input: { minHeight: 44, color: '#142745', backgroundColor: '#fff', borderWidth: 1, borderColor: '#c6d3e7', borderRadius: 10, paddingHorizontal: 11, fontSize: 14 },
  selectorInput: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  selectorTexto: { flex: 1, minWidth: 0, color: '#142745', fontSize: 14 },
  acciones: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
  boton: { minHeight: 44, justifyContent: 'center', backgroundColor: '#edf4ff', paddingHorizontal: 13, paddingVertical: 8, borderRadius: 10 },
  botonTexto: { color: '#1d4ed8', fontWeight: '700', fontSize: 13 },
  principal: { backgroundColor: '#2563eb' },
  blanco: { color: '#fff' },
  atenuado: { opacity: 0.62 },
  overlay: { flex: 1, backgroundColor: 'rgba(20,39,69,0.40)', justifyContent: 'center', alignItems: 'center', padding: 16 },
  dialogo: { width: '100%', maxWidth: 480, maxHeight: '85%', minHeight: 0, flexShrink: 1, padding: 16, gap: 10, backgroundColor: '#fff', borderRadius: 18 },
  titulo: { fontSize: 20, fontWeight: '800' },
  opciones: { flexGrow: 0, flexShrink: 1 },
  separador: { height: 5 },
  lista: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#e3eafa', borderRadius: 18, overflow: 'hidden' },
  fila: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, padding: 16, borderBottomWidth: 1, borderBottomColor: '#edf1f7' },
  filaTabla: { flexWrap: 'nowrap' },
  cabecera: { backgroundColor: '#edf4ff' },
  celda: { minWidth: 0, gap: 2 },
  celdaMovil: { flexBasis: 115, flexGrow: 1 },
  nombre: { color: '#142745', fontWeight: '700', fontSize: 14 },
  detalle: { color: '#51627a', fontSize: 13, lineHeight: 20 },
  error: { color: '#a61b30', fontSize: 13, lineHeight: 20, flexShrink: 1 },
  pie: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10, padding: 16 },
});
