import { useCallback, useEffect, useRef, useState } from 'react';
import { launchImageLibraryAsync } from 'expo-image-picker';
import { Link, useFocusEffect } from 'expo-router';
import { Image, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSession } from '../use-session';

const formato = new Intl.DateTimeFormat('es-MX', { dateStyle: 'long', timeZone: 'UTC' });
const formatoNumero = new Intl.NumberFormat('es-MX');
const maxFotoBase64 = 4 * 1024 * 1024;
const estados = {
  pendiente: { etiqueta: 'Pendiente de revisión', plural: 'Pendientes', tinta: '#754600', fondo: '#fff0cc', barra: '#c17b12' },
  aprobada: { etiqueta: 'Aprobada', plural: 'Aprobadas', tinta: '#126249', fondo: '#def4e9', barra: '#22836a' },
  rechazada: { etiqueta: 'Rechazada', plural: 'Rechazadas', tinta: '#a1354b', fondo: '#fce8ed', barra: '#c74965' },
};
const tonosFaltas = { tinta: '#a1354b', fondo: '#fce8ed', barra: '#c74965' };
const tonosSolicitudes = { tinta: '#3d4eb4', fondo: '#ecefff', barra: '#5361cc' };
const columnasEstado = [
  ['pendiente', 'pendientes'], ['aprobada', 'aprobadas'], ['rechazada', 'rechazadas'],
];
const filasResumen = [
  ['faltas', 'Faltas', tonosFaltas],
  ['total', 'Total de solicitudes', tonosSolicitudes],
  ...columnasEstado.map(([estado, campo]) => [campo, estados[estado].plural, estados[estado]]),
];

function cifra(valor) {
  return valor == null ? '—' : formatoNumero.format(valor);
}

function Boton({ texto, etiqueta, ejecutar, deshabilitado, principal, peligro, estilo, seleccionado }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={etiqueta ?? texto} disabled={deshabilitado} onPress={ejecutar}
    accessibilityState={{ disabled: !!deshabilitado, selected: seleccionado }}
    style={({ pressed }) => [styles.boton, principal && styles.primario, peligro && styles.peligro, estilo,
      (pressed || deshabilitado) && styles.atenuado]}>
    <Text style={[styles.botonTexto, principal && styles.blanco, peligro && styles.peligroTexto,
      texto === '+' && styles.simbolo]}>{texto}</Text>
  </Pressable>;
}

function EstadoSolicitud({ estado }) {
  const tono = estados[estado];
  if (!tono) return null;
  return <View style={[styles.sello, { backgroundColor: tono.fondo }]}>
    <View style={[styles.punto, { backgroundColor: tono.barra }]} />
    <Text style={[styles.selloTexto, { color: tono.tinta }]}>{tono.etiqueta}</Text>
  </View>;
}

export default function Justificaciones({ fecha }) {
  const { empleado } = useSession();
  const [vista, setVista] = useState('propias');
  return <View style={styles.panel}>
    {!fecha && empleado.rol === 'administrativo' && <View style={styles.pestanas}>
      <Boton texto="Mis solicitudes" principal={vista === 'propias'} seleccionado={vista === 'propias'} ejecutar={() => setVista('propias')} />
      <Boton texto="Por revisar" principal={vista === 'revision'} seleccionado={vista === 'revision'} ejecutar={() => setVista('revision')} />
    </View>}
    <Bandeja key={vista} fecha={fecha} vista={vista} />
    {fecha && <Link href="/solicitudes" replace asChild>
      <Pressable accessibilityRole="link" style={styles.boton}><Text style={styles.botonTexto}>Ver mis solicitudes</Text></Pressable>
    </Link>}
  </View>;
}

function Bandeja({ fecha, vista }) {
  const { empleado, biometria, gestionar_catalogo, borradorJustificacion, setBorradorJustificacion } = useSession();
  const idEmpleado = empleado.id;
  const enRevision = vista === 'revision';
  const [folio, setFolio] = useState(null);
  const [consulta, setConsulta] = useState({ cursores: [] });
  const [respuesta, setRespuesta] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const [mensaje, setMensaje] = useState('');
  const [error, setError] = useState('');
  const enviando = useRef(false);
  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    if (fecha) setBorradorJustificacion(borrador => borrador?.idEmpleado === idEmpleado &&
      borrador.fecha === fecha && borrador.retomar ? { ...borrador, retomar: false } : borrador);
    const antes_de = consulta.cursores[consulta.cursores.length - 1];
    gestionar_catalogo({ accion: 'listar_justificaciones', vista, fecha, antes_de }, controller.signal)
      .then(datos => { if (!controller.signal.aborted) setRespuesta({ consulta, datos }); })
      .catch(fallo => { if (!controller.signal.aborted) setRespuesta({ consulta, error: fallo.message }); });
    return () => controller.abort();
  }, [consulta, fecha, gestionar_catalogo, idEmpleado, setBorradorJustificacion, vista]));
  const resultado = respuesta?.consulta === consulta ? respuesta : null;
  const datos = resultado?.datos;
  const borrador = borradorJustificacion?.idEmpleado === idEmpleado && borradorJustificacion.fecha === fecha
    ? borradorJustificacion : null;
  const motivo = borrador?.motivo ?? '';
  const foto = borrador?.foto;

  function actualizarBorrador(cambios) {
    setBorradorJustificacion(anterior => anterior?.idEmpleado === idEmpleado && anterior.fecha === fecha
      ? { ...anterior, ...cambios } : { idEmpleado, fecha, ...cambios });
  }

  async function elegirFoto() {
    const seleccion = Symbol();
    actualizarBorrador({ seleccion, errorFoto: '', retomar: Platform.OS !== 'web' && biometria });
    function terminarSeleccion(cambios) {
      setBorradorJustificacion(anterior => anterior?.seleccion === seleccion
        ? { ...anterior, ...cambios, seleccion: null } : anterior);
    }

    try {
      const resultado = await launchImageLibraryAsync({ mediaTypes: ['images'], base64: true, quality: 0.8 });
      if (resultado.canceled) { terminarSeleccion({}); return; }
      const imagen = resultado.assets[0];
      if (Platform.OS === 'web' && imagen?.uri.startsWith('blob:')) URL.revokeObjectURL(imagen.uri);
      const base64 = imagen?.base64;
      if (!base64 || base64.length > maxFotoBase64) {
        terminarSeleccion({ errorFoto: 'Elige una foto JPG o PNG de hasta 3 MB.' });
        return;
      }
      const tipo = base64.startsWith('/9j/') ? 'image/jpeg' : base64.startsWith('iVBORw0KGg') ? 'image/png' : null;
      if (!tipo) {
        terminarSeleccion({ errorFoto: 'Elige una foto en formato JPG o PNG.' });
        return;
      }
      terminarSeleccion({ foto: { base64, tipo } });
    } catch {
      terminarSeleccion({ errorFoto: 'No se pudo abrir la foto. Intenta elegir otra.' });
    }
  }

  function enviarJustificacion() {
    const solicitud = { accion: 'solicitar_justificacion', fecha, motivo: motivo.trim() };
    guardar(foto ? { ...solicitud, accion: 'solicitar_justificacion_con_foto', foto: foto.base64 } : solicitud,
      'Solicitud enviada para revisión.');
  }

  async function guardar(solicitud, confirmacion) {
    if (enviando.current) return;
    enviando.current = true;
    setOcupado(true);
    setError('');
    setMensaje('');
    try {
      await gestionar_catalogo(solicitud);
      setMensaje(confirmacion);
      if (fecha) setBorradorJustificacion(anterior => anterior?.idEmpleado === idEmpleado &&
        anterior.fecha === fecha ? null : anterior);
      setConsulta({ cursores: [] });
    } catch (fallo) {
      setError(fallo.message);
      setConsulta({ cursores: consulta.cursores });
    } finally {
      setFolio(null);
      enviando.current = false;
      setOcupado(false);
    }
  }

  return <View style={styles.panel}>
    <View style={styles.cabecera}>
      <View style={styles.identidad}>
        <Text accessibilityRole="header" style={styles.titulo}>{fecha ? formato.format(new Date(fecha)) :
          enRevision ? 'Faltas por revisar' : 'Mis solicitudes'}</Text>
        {!fecha && !!datos?.registros.length && <Text style={styles.fecha}>
          {cifra(datos.registros.length)} {datos.registros.length === 1 ? 'solicitud' : 'solicitudes'} en esta página
        </Text>}
      </View>
      <Boton texto="Actualizar" deshabilitado={ocupado} ejecutar={() => setConsulta({ cursores: [] })} />
    </View>
    {mensaje ? <Text accessibilityLiveRegion="polite" style={styles.exito}>{mensaje}</Text> : null}
    {error || resultado?.error ? <Text accessibilityRole="alert" style={styles.error}>{error || resultado.error}</Text> : null}
    {!resultado && <Text style={styles.texto}>Consultando solicitudes…</Text>}
    {datos && fecha && !datos.registros.length && <View style={styles.tarjeta}>
      <Text style={styles.titulo}>Motivo de la falta</Text>
      <TextInput accessibilityLabel="Motivo de la falta" multiline maxLength={500} editable={!ocupado}
        value={motivo} onChangeText={valor => actualizarBorrador({ motivo: valor })}
        placeholder="Explica por qué faltaste" style={styles.entrada} />
      <View style={styles.motivo}>
        <Text style={styles.subtitulo}>Foto opcional</Text>
        {foto ? <Image accessibilityLabel="Vista previa de la foto adjunta" resizeMode="contain"
          source={{ uri: `data:${foto.tipo};base64,${foto.base64}` }} style={styles.vistaPrevia} />
          : <Text style={styles.fecha}>JPG o PNG de hasta 3 MB.</Text>}
        {borrador?.errorFoto ? <Text accessibilityRole="alert" style={styles.error}>{borrador.errorFoto}</Text> : null}
        <View style={styles.acciones}>
          <Boton texto={foto ? 'Cambiar foto' : 'Adjuntar foto'} deshabilitado={ocupado || !!borrador?.seleccion} ejecutar={elegirFoto} />
          {foto && <Boton texto="Quitar foto" deshabilitado={ocupado || !!borrador?.seleccion}
            ejecutar={() => actualizarBorrador({ foto: null, errorFoto: '' })} />}
        </View>
      </View>
      <Boton texto={ocupado ? 'Enviando…' : 'Enviar solicitud'} principal
        deshabilitado={ocupado || !!borrador?.seleccion || !motivo.trim()}
        ejecutar={enviarJustificacion} />
    </View>}
    {datos && !fecha && !datos.registros.length && <View style={styles.tarjeta}>
      <Text style={styles.texto}>{enRevision ? 'No hay solicitudes pendientes de otras personas.' : 'No hay solicitudes en esta página.'}</Text>
    </View>}
    {datos?.registros.map(s => <View key={s.id} style={styles.tarjeta}>
      <View style={styles.cabecera}>
        <View style={styles.identidad}>
          <Text style={styles.titulo}>{[s.persona?.nombre, s.persona?.apellido].filter(Boolean).join(' ') || 'Empleado'}</Text>
          <Text style={styles.fecha}>Clave #{s.id_empleado} · Solicitud #{s.id}</Text>
        </View>
        {enRevision && <Boton texto="+" etiqueta={`Ver detalle de la solicitud #${s.id}`} principal estilo={styles.botonDetalle}
          deshabilitado={ocupado} ejecutar={() => setFolio(s.id)} />}
      </View>
      <View style={styles.metadatos}>
        <Text style={styles.fecha}>{formato.format(new Date(s.fecha_falta))}</Text>
        <EstadoSolicitud estado={s.estado} />
      </View>
      <Text style={styles.texto}>{s.descripcion}</Text>
    </View>)}
    {enRevision && folio !== null && <DetalleSolicitud key={folio} folio={folio} ocupado={ocupado}
      cerrar={() => { if (!enviando.current) setFolio(null); }}
      resolver={estado => guardar({ accion: 'resolver_justificacion', id: folio, estado }, `Solicitud #${folio} ${estado}.`)} />}
    <View style={styles.acciones}>
      {!!consulta.cursores.length && <Boton texto="Anterior" deshabilitado={ocupado}
        ejecutar={() => setConsulta({ cursores: consulta.cursores.slice(0, -1) })} />}
      {!!datos?.siguiente && <Boton texto="Siguiente" deshabilitado={ocupado}
        ejecutar={() => setConsulta({ cursores: [...consulta.cursores, datos.siguiente] })} />}
    </View>
  </View>;
}

function DetalleSolicitud({ folio, ocupado, cerrar, resolver }) {
  const { empleado, gestionar_catalogo } = useSession();
  const [detalle, setDetalle] = useState(null);
  const [error, setError] = useState('');
  const [intento, setIntento] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    gestionar_catalogo({ accion: 'detalle_justificacion', id: folio }, controller.signal)
      .then(datos => { if (!controller.signal.aborted) setDetalle(datos.detalle); })
      .catch(fallo => { if (!controller.signal.aborted) setError(fallo.message); });
    return () => controller.abort();
  }, [folio, gestionar_catalogo, intento]);
  const p = detalle?.persona;
  const puedeResolver = empleado.rol === 'administrativo' && detalle?.estado === 'pendiente' && p.id !== empleado.id;
  const horarios = p ? [[p.entrada1, p.salida1], [p.entrada2, p.salida2]].filter(([e,s]) => e && s)
    .map(([e,s]) => `${e.slice(0,5)}–${s.slice(0,5)}`).join(' / ') : '';
  const instante = detalle && new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short', timeZone: detalle.zona });
  return <Modal visible transparent animationType="fade" onRequestClose={cerrar}>
    <View style={styles.fondo}>
      <View accessibilityViewIsModal style={styles.dialogo}>
        <View style={styles.cabecera}>
          <View style={styles.identidad}>
            <Text accessibilityRole="header" style={styles.titulo}>Revisar solicitud</Text>
            <Text style={styles.fecha}>Folio #{folio}</Text>
          </View>
          <Boton texto="Cerrar" deshabilitado={ocupado} ejecutar={cerrar} />
        </View>
        <ScrollView style={styles.desplazamiento} contentContainerStyle={styles.contenido}>
          {error ? <>
            <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
            <Boton texto="Reintentar" ejecutar={() => { setError(''); setIntento(i => i + 1); }} />
          </> : !detalle ? <Text style={styles.texto}>Cargando expediente…</Text> : <>
            <View style={styles.perfil}>
              <View style={styles.perfilCabecera}>
                <Text style={styles.nombre}>{p.nombre}</Text>
                <Text style={styles.perfilMeta}>Clave #{p.id} · {p.rol === 'administrativo' ? 'Administrativo' : 'Empleado'} · {p.activo ? 'Activo' : 'Inactivo'}</Text>
              </View>
              <View style={styles.datosPerfil}>
                {[
                  ['Área', `${p.area} (#${p.id_area})`],
                  ['Fecha de alta', p.fecha_alta ? formato.format(new Date(p.fecha_alta)) : 'Sin confirmar'],
                  ['Horario', [`${p.horario} (#${p.id_horario})`, horarios].filter(Boolean).join(' · ')],
                  ['Correo', p.correo || 'Sin registrar'],
                ].map(([etiqueta, valor]) => <View key={etiqueta} style={styles.dato}>
                  <Text style={styles.etiqueta}>{etiqueta}</Text>
                  <Text style={styles.valor}>{valor}</Text>
                </View>)}
              </View>
            </View>
            <View style={styles.motivo}>
              <View style={styles.cabecera}>
                <Text accessibilityRole="header" style={styles.subtitulo}>Motivo de la falta</Text>
                <EstadoSolicitud estado={detalle.estado} />
              </View>
              <Text style={styles.fecha}>{formato.format(new Date(detalle.fecha_falta))}</Text>
              <Text style={styles.texto}>{detalle.descripcion}</Text>
              <Text style={styles.fecha}>Enviada el {instante.format(new Date(detalle.fecha_solicitud))}</Text>
              {detalle.fecha_resolucion && <Text style={styles.fecha}>Resuelta el {instante.format(new Date(detalle.fecha_resolucion))}</Text>}
            </View>
            {(detalle.foto_url || detalle.foto_error) && <FotoEvidencia key={`${intento}-${detalle.foto_url ?? ''}`}
              uri={detalle.foto_url} recargar={() => setIntento(i => i + 1)} ocupado={ocupado} />}
            <ResumenJustificacion resumen={detalle.resumen} />
          </>}
        </ScrollView>
        {puedeResolver && <View style={styles.pieDialogo}>
          <Boton texto="Rechazar" peligro deshabilitado={ocupado} ejecutar={() => resolver('rechazada')} />
          <Boton texto="Aprobar" principal deshabilitado={ocupado} ejecutar={() => resolver('aprobada')} />
        </View>}
      </View>
    </View>
  </Modal>;
}

function FotoEvidencia({ uri, recargar, ocupado }) {
  const [fallo, setFallo] = useState(false);
  return <View style={styles.motivo}>
    <Text accessibilityRole="header" style={styles.subtitulo}>Foto adjunta</Text>
    {uri && !fallo ? <Image accessibilityLabel="Foto adjunta a la justificación" resizeMode="contain"
      source={{ uri }} onError={() => setFallo(true)} style={styles.fotoEvidencia} /> : <>
        <Text accessibilityRole="alert" style={styles.error}>No se pudo cargar la foto adjunta.</Text>
        <Boton texto="Reintentar cargar foto" deshabilitado={ocupado} ejecutar={recargar} />
      </>}
  </View>;
}

function ResumenJustificacion({ resumen }) {
  const maximo = Math.max(1, ...resumen.map(periodo => Math.max(periodo.faltas ?? 0, periodo.total)));
  return <View style={styles.resumen}>
    <View style={styles.resumenIntro}>
      <Text accessibilityRole="header" style={styles.titulo}>Resumen de asistencia</Text>
      <Text style={styles.fecha}>Semana, mes y año de la falta seleccionada. Las faltas incluyen las justificadas.</Text>
    </View>
    <View style={styles.graficas}>
      <View style={styles.grafica}>
        <Text accessibilityRole="header" style={styles.subtitulo}>Faltas</Text>
        {resumen.map(periodo => <FilaGrafica key={periodo.nombre} periodo={periodo.nombre}
          total={periodo.faltas} color={tonosFaltas.tinta}>
          <View style={{ width: `${(periodo.faltas ?? 0) / maximo * 100}%`, backgroundColor: tonosFaltas.barra }} />
        </FilaGrafica>)}
        {resumen.every(periodo => periodo.faltas == null) && <Text style={styles.fecha}>
          El cálculo requiere una cuenta activa con fecha de alta.
        </Text>}
      </View>
      <View style={styles.grafica}>
        <Text accessibilityRole="header" style={styles.subtitulo}>Solicitudes de justificación</Text>
        {resumen.map(periodo => <FilaGrafica key={periodo.nombre} periodo={periodo.nombre}
          total={periodo.total} color={tonosSolicitudes.tinta}>
          {columnasEstado.map(([estado, campo]) => <View key={estado}
            style={{ width: `${periodo[campo] / maximo * 100}%`, backgroundColor: estados[estado].barra }} />)}
        </FilaGrafica>)}
        <View style={styles.leyenda}>
          {columnasEstado.map(([estado]) => <View key={estado} style={styles.leyendaItem}>
            <View style={[styles.punto, { backgroundColor: estados[estado].barra }]} />
            <Text style={styles.leyendaTexto}>{estados[estado].plural}</Text>
          </View>)}
        </View>
      </View>
    </View>
    <View style={styles.tabla}>
      <View style={[styles.fila, styles.encabezadoTabla]}>
        <Text style={[styles.concepto, styles.etiqueta]}>Concepto</Text>
        {resumen.map(periodo => <Text key={periodo.nombre} style={[styles.cifra, styles.etiqueta]}>{periodo.nombre}</Text>)}
      </View>
      {filasResumen.map(([campo, titulo, tono], indice) => <View key={campo} style={[styles.fila, indice % 2 === 1 && styles.filaAlterna]}>
        <Text style={[styles.concepto, campo === 'total' && styles.totalTabla]}>{titulo}</Text>
        {resumen.map(periodo => <View key={periodo.nombre} style={styles.celda}>
          <Text style={[styles.cifraTabla, { backgroundColor: tono.fondo, color: tono.tinta }]}>{cifra(periodo[campo])}</Text>
        </View>)}
      </View>)}
    </View>
  </View>;
}

function FilaGrafica({ periodo, total, color, children }) {
  return <View style={styles.filaGrafica} accessible accessibilityLabel={`${periodo}, ${total == null ? 'sin dato' : cifra(total)}`}>
    <Text style={styles.periodoGrafica}>{periodo}</Text>
    <View style={styles.pista}>{children}</View>
    <Text style={[styles.numeroGrafica, { color }]}>{cifra(total)}</Text>
  </View>;
}

const styles = StyleSheet.create({
  panel: { gap: 14, maxWidth: 800, width: '100%' },
  identidad: { flex: 1, minWidth: 100, gap: 4 },
  cabecera: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 },
  acciones: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  pestanas: { flexDirection: 'row', flexWrap: 'wrap', alignSelf: 'flex-start', padding: 4, gap: 4, borderRadius: 14, backgroundColor: '#eaf0fa' },
  tarjeta: {
    padding: 16, gap: 12, borderRadius: 16, borderWidth: 1, borderColor: '#dce5f3', backgroundColor: '#fff',
    boxShadow: '0 3px 12px rgba(20,39,69,0.05)',
  },
  metadatos: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  sello: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, paddingVertical: 5, paddingHorizontal: 9, borderRadius: 20 },
  selloTexto: { fontSize: 12, fontWeight: '700', flexShrink: 1 },
  punto: { width: 7, height: 7, borderRadius: 4 },
  titulo: { color: '#142745', fontWeight: '800', fontSize: 19, letterSpacing: -0.3 },
  subtitulo: { color: '#142745', fontWeight: '700', fontSize: 16, flexShrink: 1 },
  texto: { color: '#33435c', fontSize: 14, lineHeight: 22 },
  fecha: { color: '#53647d', fontSize: 13, lineHeight: 19 },
  entrada: { minHeight: 96, textAlignVertical: 'top', borderColor: '#c5d3e8', borderWidth: 1, padding: 12, borderRadius: 10, color: '#142745' },
  boton: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 14, borderRadius: 10, backgroundColor: '#eaf1ff' },
  botonTexto: { color: '#2458c0', fontWeight: '700' },
  primario: { backgroundColor: '#244fb5' },
  blanco: { color: '#fff' },
  botonDetalle: { minWidth: 44, paddingHorizontal: 10 },
  simbolo: { fontSize: 25, lineHeight: 28 },
  peligro: { backgroundColor: '#fce8ed' },
  peligroTexto: { color: '#a1354b' },
  atenuado: { opacity: 0.55 },
  error: { color: '#9b2526', padding: 10, borderRadius: 10, backgroundColor: '#fce8ed' },
  exito: { color: '#126249', padding: 10, borderRadius: 10, backgroundColor: '#def4e9' },
  fondo: { flex: 1, padding: 12, backgroundColor: 'rgba(15,32,59,0.58)', alignItems: 'center', justifyContent: 'center' },
  dialogo: {
    width: '100%', maxWidth: 820, maxHeight: '94%', backgroundColor: '#fff', borderRadius: 20, padding: 14, gap: 12,
    boxShadow: '0 16px 52px rgba(15,32,59,0.24)',
  },
  desplazamiento: { flexGrow: 0, flexShrink: 1 },
  contenido: { paddingBottom: 4, gap: 14 },
  pieDialogo: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, borderTopWidth: 1, borderColor: '#e1e8f3', paddingTop: 12 },
  perfil: { borderWidth: 1, borderColor: '#dce5f3', borderRadius: 16, overflow: 'hidden', backgroundColor: '#f7f9ff' },
  perfilCabecera: { padding: 16, gap: 3, backgroundColor: '#192f58' },
  nombre: { color: '#fff', fontWeight: '800', fontSize: 24, letterSpacing: -0.4 },
  perfilMeta: { color: '#dce8ff', fontSize: 13, lineHeight: 19 },
  datosPerfil: { flexDirection: 'row', flexWrap: 'wrap', padding: 12, gap: 8 },
  dato: { flexBasis: '44%', minWidth: 156, flexGrow: 1, flexShrink: 1, gap: 3, padding: 10, borderRadius: 9, backgroundColor: '#fff' },
  etiqueta: { fontSize: 12, fontWeight: '700', color: '#53647d' },
  valor: { color: '#142745', fontSize: 14, fontWeight: '600' },
  motivo: { gap: 7, padding: 14, borderRadius: 14, backgroundColor: '#f4f7fd' },
  vistaPrevia: { width: '100%', height: 180, borderRadius: 8, backgroundColor: '#eaf0fa' },
  fotoEvidencia: { width: '100%', height: 340, borderRadius: 8, backgroundColor: '#eaf0fa' },
  resumen: { gap: 12 },
  resumenIntro: { gap: 4 },
  graficas: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  grafica: { flexBasis: 275, flexGrow: 1, flexShrink: 1, gap: 8, padding: 12, borderColor: '#dce5f3', borderWidth: 1, borderRadius: 14 },
  filaGrafica: { flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 26 },
  periodoGrafica: { minWidth: 58, color: '#53647d', fontSize: 12, fontWeight: '600' },
  pista: { flex: 1, flexDirection: 'row', height: 10, overflow: 'hidden', borderRadius: 6, backgroundColor: '#edf1f8' },
  numeroGrafica: { minWidth: 36, textAlign: 'right', fontSize: 18, fontWeight: '800', fontVariant: ['tabular-nums'] },
  leyenda: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  leyendaItem: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  leyendaTexto: { color: '#53647d', fontSize: 11, fontWeight: '600' },
  tabla: { overflow: 'hidden', borderRadius: 14, borderWidth: 1, borderColor: '#dce5f3' },
  fila: { flexDirection: 'row', alignItems: 'center', minHeight: 39, paddingHorizontal: 8, paddingVertical: 5, gap: 2 },
  encabezadoTabla: { backgroundColor: '#eaf0fb' },
  filaAlterna: { backgroundColor: '#f7f9fd' },
  concepto: { flex: 2.1, color: '#33435c', fontSize: 13 },
  totalTabla: { fontWeight: '700', color: '#142745' },
  cifra: { flex: 1, textAlign: 'center' },
  celda: { flex: 1, alignItems: 'center' },
  cifraTabla: {
    minWidth: 28, maxWidth: '100%', paddingHorizontal: 4, paddingVertical: 3, borderRadius: 7, textAlign: 'center',
    fontSize: 13, fontWeight: '800', fontVariant: ['tabular-nums'],
  },
});
