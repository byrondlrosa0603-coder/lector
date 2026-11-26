import { useCallback, useRef, useState } from 'react';
import { Link, useFocusEffect } from 'expo-router';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSession } from '../use-session';

const formato = new Intl.DateTimeFormat('es-MX', { dateStyle: 'long', timeZone: 'UTC' });
const etiquetas = { pendiente: 'Pendiente de revisión', aprobada: 'Aprobada', rechazada: 'Rechazada' };

function Boton({ texto, ejecutar, deshabilitado, principal }) {
  return <Pressable accessibilityRole="button" disabled={deshabilitado} onPress={ejecutar}
    style={({ pressed }) => [styles.boton, principal && styles.primario, (pressed || deshabilitado) && styles.atenuado]}>
    <Text style={[styles.botonTexto, principal && styles.blanco]}>{texto}</Text>
  </Pressable>;
}

export default function Justificaciones({ fecha }) {
  const { empleado } = useSession();
  const [vista, setVista] = useState('propias');
  return <View style={styles.panel}>
    {!fecha && empleado.rol === 'administrativo' && <View style={styles.acciones}>
      <Boton texto="Mis solicitudes" principal={vista === 'propias'} ejecutar={() => setVista('propias')} />
      <Boton texto="Por revisar" principal={vista === 'revision'} ejecutar={() => setVista('revision')} />
    </View>}
    <Bandeja key={vista} fecha={fecha} vista={vista} />
    {fecha && <Link href="/solicitudes" replace asChild>
      <Pressable accessibilityRole="link" style={styles.boton}><Text style={styles.botonTexto}>Ver mis solicitudes</Text></Pressable>
    </Link>}
  </View>;
}

function Bandeja({ fecha, vista }) {
  const { empleado, gestionar_catalogo } = useSession();
  const [consulta, setConsulta] = useState({ cursores: [] });
  const [respuesta, setRespuesta] = useState(null);
  const [motivo, setMotivo] = useState('');
  const [ocupado, setOcupado] = useState(false);
  const [mensaje, setMensaje] = useState('');
  const [error, setError] = useState('');
  const enviando = useRef(false);
  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    const antes_de = consulta.cursores[consulta.cursores.length - 1];
    gestionar_catalogo({ accion: 'listar_justificaciones', vista, fecha, antes_de }, controller.signal)
      .then(datos => { if (!controller.signal.aborted) setRespuesta({ consulta, datos }); })
      .catch(fallo => { if (!controller.signal.aborted) setRespuesta({ consulta, error: fallo.message }); });
    return () => controller.abort();
  }, [consulta, fecha, gestionar_catalogo, vista]));
  const resultado = respuesta?.consulta === consulta ? respuesta : null;
  const datos = resultado?.datos;

  async function guardar(solicitud, confirmacion) {
    if (enviando.current) return;
    enviando.current = true;
    setOcupado(true);
    setError('');
    setMensaje('');
    try {
      await gestionar_catalogo(solicitud);
      setMensaje(confirmacion);
      setMotivo('');
      setConsulta({ cursores: [] });
    } catch (fallo) {
      setError(fallo.message);
      setConsulta({ cursores: consulta.cursores });
    } finally {
      enviando.current = false;
      setOcupado(false);
    }
  }

  return <View style={styles.panel}>
    <View style={styles.cabecera}>
      <Text accessibilityRole="header" style={styles.titulo}>{fecha ? formato.format(new Date(fecha)) :
        vista === 'revision' ? 'Faltas por revisar' : 'Mis solicitudes'}</Text>
      <Boton texto="Actualizar" deshabilitado={ocupado} ejecutar={() => setConsulta({ cursores: [] })} />
    </View>
    {mensaje ? <Text accessibilityLiveRegion="polite" style={styles.texto}>{mensaje}</Text> : null}
    {error || resultado?.error ? <Text accessibilityRole="alert" style={styles.error}>{error || resultado.error}</Text> : null}
    {!resultado && <Text style={styles.texto}>Consultando solicitudes…</Text>}
    {datos && fecha && !datos.registros.length && <View style={styles.tarjeta}>
      <Text style={styles.titulo}>Motivo de la falta</Text>
      <TextInput accessibilityLabel="Motivo de la falta" multiline maxLength={500} editable={!ocupado}
        value={motivo} onChangeText={setMotivo} placeholder="Explica por qué faltaste" style={styles.entrada} />
      <Boton texto={ocupado ? 'Enviando…' : 'Enviar solicitud'} principal deshabilitado={ocupado || !motivo.trim()}
        ejecutar={() => guardar({ accion: 'solicitar_justificacion', fecha, motivo: motivo.trim() }, 'Solicitud enviada para revisión.')} />
    </View>}
    {datos && !fecha && !datos.registros.length && <Text style={styles.texto}>
      {vista === 'revision' ? 'No hay solicitudes pendientes de otras personas.' : 'No hay solicitudes en esta página.'}
    </Text>}
    {datos?.registros.map(s => <View key={s.id} style={styles.tarjeta}>
      <Text style={styles.titulo}>{vista === 'revision' ? [s.persona?.nombre, s.persona?.apellido].filter(Boolean).join(' ') || `Empleado #${s.id_empleado}` : `Solicitud #${s.id}`}</Text>
      <Text style={styles.fecha}>{formato.format(new Date(s.fecha_falta))} · {etiquetas[s.estado]}</Text>
      <Text style={styles.texto}>{s.descripcion}</Text>
      {vista === 'revision' && s.estado === 'pendiente' && s.id_empleado !== empleado.id && <View style={styles.acciones}>
        <Boton texto="Aprobar" principal deshabilitado={ocupado}
          ejecutar={() => guardar({ accion: 'resolver_justificacion', id: s.id, estado: 'aprobada' }, `Solicitud #${s.id} aprobada.`)} />
        <Boton texto="Rechazar" deshabilitado={ocupado}
          ejecutar={() => guardar({ accion: 'resolver_justificacion', id: s.id, estado: 'rechazada' }, `Solicitud #${s.id} rechazada.`)} />
      </View>}
    </View>)}
    <View style={styles.acciones}>
      {!!consulta.cursores.length && <Boton texto="Anterior" deshabilitado={ocupado}
        ejecutar={() => setConsulta({ cursores: consulta.cursores.slice(0, -1) })} />}
      {!!datos?.siguiente && <Boton texto="Siguiente" deshabilitado={ocupado}
        ejecutar={() => setConsulta({ cursores: [...consulta.cursores, datos.siguiente] })} />}
    </View>
  </View>;
}

const styles = StyleSheet.create({
  panel: { gap: 14, maxWidth: 720, width: '100%' },
  cabecera: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 },
  acciones: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  tarjeta: { padding: 18, gap: 10, borderRadius: 16, borderWidth: 1, borderColor: '#dbe5f5', backgroundColor: '#fff' },
  titulo: { color: '#142745', fontWeight: '700', fontSize: 17 },
  texto: { color: '#33435c', lineHeight: 22 }, fecha: { color: '#475569', fontWeight: '600' },
  entrada: { minHeight: 96, textAlignVertical: 'top', borderColor: '#9caec6', borderWidth: 1, padding: 12, borderRadius: 10, color: '#142745' },
  boton: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 10, backgroundColor: '#eaf1ff' },
  botonTexto: { color: '#2458c0', fontWeight: '700' }, primario: { backgroundColor: '#2458c0' },
  blanco: { color: '#fff' }, atenuado: { opacity: 0.55 }, error: { color: '#9b2526' },
});
