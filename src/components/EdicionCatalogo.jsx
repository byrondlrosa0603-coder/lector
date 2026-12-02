import { useEffect, useRef, useState } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSession } from '../use-session';
import { es_fecha_iso, listar_catalogo_completo } from '../services/login';

const nombre = { campo: 'nombre', etiqueta: 'Nombre', required: true, maxLength: 100 };
const campos = {
  empleados: [
    nombre,
    { campo: 'apellido', etiqueta: 'Apellido', required: true, maxLength: 100 },
    { campo: 'correo', etiqueta: 'Correo electrónico', inputMode: 'email', maxLength: 150, autoComplete: 'off' },
    { campo: 'rol', etiqueta: 'Rol', opciones: [['empleado', 'Empleado'], ['administrativo', 'Administrativo']], inicial: 'empleado' },
    { campo: 'estado', etiqueta: 'Estado', opciones: [['true', 'Activo'], ['false', 'Inactivo']], inicial: 'true' },
    { campo: 'id_area', etiqueta: 'Área', referencia: 'areas', required: true },
    { campo: 'id_horario', etiqueta: 'Horario', referencia: 'horarios', required: true },
    { campo: 'fecha_alta', etiqueta: 'Fecha de alta', type: 'date', max: '9999-12-31' },
    { campo: 'password', etiqueta: 'Contraseña inicial', type: 'password', required: true,
      minLength: 8, maxLength: 128, autoComplete: 'new-password' },
  ],
  areas: [nombre],
  horarios: [
    nombre,
    { campo: 'hora1_e', etiqueta: 'Primera entrada', required: true, placeholder: '08:00' },
    { campo: 'hora1_s', etiqueta: 'Primera salida', required: true, placeholder: '13:00' },
    { campo: 'hora2_e', etiqueta: 'Segunda entrada (opcional)', placeholder: '14:00' },
    { campo: 'hora2_s', etiqueta: 'Segunda salida (opcional)', placeholder: '17:00' },
  ],
  servicios: [
    { ...nombre, maxLength: 150 },
    { campo: 'descripcion', etiqueta: 'Descripción (opcional)', maxLength: 500 },
    { campo: 'precio', etiqueta: 'Precio', inputMode: 'decimal', placeholder: '0.00' },
    { campo: 'hora', etiqueta: 'Hora de referencia (opcional)', placeholder: 'HH:MM' },
    { campo: 'estado', etiqueta: 'Estado', opciones: [['true', 'Activo'], ['false', 'Inactivo']] },
  ],
};

async function opciones_catalogo(gestionar_catalogo, catalogo, signal) {
  const registros = await listar_catalogo_completo(gestionar_catalogo, catalogo, signal);
  return registros.map(registro => [String(registro.id), `#${registro.id} · ${registro.nombre}`]);
}

export default function EdicionCatalogo({ modulo, operacion, onCerrar, onGuardado }) {
  const { gestionar_catalogo, empleado } = useSession();
  const { accion, registro, estado } = operacion;
  const catalogo = modulo.catalogo;
  const servicios = catalogo === 'servicios';
  const usar_controles_nativos = servicios || Platform.OS !== 'web';
  const crear = accion === 'crear';
  const borrar = accion === 'borrar';
  const cambiar_estado = typeof estado === 'boolean';
  const formulario = campos[catalogo].filter(({ campo }) =>
    crear ? campo !== 'fecha_alta' : campo !== 'password');
  const [inicial] = useState(() => Object.fromEntries(formulario.map(({ campo, inicial }) => [
    campo,
    String(servicios && campo === 'estado' ? (crear || registro.estado === true) : registro?.[campo] ?? inicial ?? ''),
  ])));
  const [valores, set_valores] = useState(inicial);
  const [error, set_error] = useState('');
  const [guardando, set_guardando] = useState(false);
  const [resultado_incierto, set_resultado_incierto] = useState(false);
  const pendiente = useRef(false);
  const necesita_referencias = catalogo === 'empleados' && !borrar;
  const [referencias, set_referencias] = useState(null);
  const [error_referencias, set_error_referencias] = useState('');
  const [intento, set_intento] = useState(0);
  const cuenta_actual = catalogo === 'empleados' && registro?.id === empleado.id;

  useEffect(() => {
    if (!necesita_referencias) return;
    const controller = new AbortController();
    Promise.all([
      opciones_catalogo(gestionar_catalogo, 'areas', controller.signal),
      opciones_catalogo(gestionar_catalogo, 'horarios', controller.signal),
    ]).then(([areas, horarios]) => {
      if (!controller.signal.aborted) set_referencias({ areas, horarios });
    }).catch(fallo => {
      if (!controller.signal.aborted) set_error_referencias(fallo.message);
    });
    return () => controller.abort();
  }, [gestionar_catalogo, intento, necesita_referencias]);

  const referencias_vacias = referencias && (!referencias.areas.length || !referencias.horarios.length);
  const faltan_referencias = necesita_referencias && (!referencias || referencias_vacias);
  const impedir_envio = guardando || faltan_referencias || resultado_incierto;
  const nombre_registro = registro && [registro.nombre, registro.apellido].filter(Boolean).join(' ');

  function cerrar() {
    if (!pendiente.current) onCerrar();
  }

  async function enviar(event) {
    event?.preventDefault();
    if (pendiente.current || impedir_envio) return;
    const solicitud = { accion, catalogo, ...(registro ? { id: registro.id } : {}) };
    if (cambiar_estado) {
      solicitud.datos = { estado };
    } else if (!borrar) {
      const faltante = formulario.find(({ campo, required }) => required && !valores[campo].trim());
      if (faltante) {
        set_error(servicios ? 'Escribe el nombre del servicio.' : `Completa el campo «${faltante.etiqueta}».`);
        return;
      }
      if (crear && catalogo === 'empleados' && valores.password.length < 8) {
        set_error('La contraseña inicial debe tener al menos 8 caracteres.');
        return;
      }
      if (valores.fecha_alta && !es_fecha_iso(valores.fecha_alta.trim())) {
        set_error('Escribe una fecha de alta válida en formato AAAA-MM-DD.');
        return;
      }
      const datos = {};
      const cambio_segundo = valores.hora2_e !== inicial.hora2_e || valores.hora2_s !== inicial.hora2_s;
      for (const { campo } of formulario) {
        if (campo === 'password') continue;
        const valor = valores[campo].trim();
        const es_segundo = campo === 'hora2_e' || campo === 'hora2_s';
        if (!crear && valores[campo] === inicial[campo] && !(es_segundo && cambio_segundo)) continue;
        if (campo === 'id_area' || campo === 'id_horario') datos[campo] = Number(valor);
        else if (campo === 'estado') datos[campo] = valor === 'true';
        else if (campo === 'precio') {
          if (crear && !valor) continue; // Usa el precio predeterminado del catálogo.
          if (!/^\d{1,8}(?:[.,]\d{1,2})?$/.test(valor)) {
            set_error('Escribe un precio de 0 a 99,999,999.99 con hasta dos decimales.');
            return;
          }
          datos[campo] = Number(valor.replace(',', '.'));
        } else datos[campo] = valor || null;
      }
      if (!Object.keys(datos).length) { cerrar(); return; }
      solicitud.datos = datos;
      if (crear && catalogo === 'empleados') solicitud.password = valores.password;
    }
    pendiente.current = true;
    set_guardando(true);
    set_error('');
    try {
      const resultado = await gestionar_catalogo(solicitud);
      onGuardado(accion, resultado);
    } catch (fallo) {
      set_error(fallo.message || 'No se pudo confirmar la operación. Revisa la lista antes de repetirla.');
      if (fallo.resultado_incierto) set_resultado_incierto(true);
    } finally {
      pendiente.current = false;
      set_guardando(false);
    }
  }

  const verbo_estado = estado ? 'Activar' : 'Desactivar';
  const verbos = { crear: servicios ? 'Agregar' : 'Crear', actualizar: servicios ? 'Editar' : 'Modificar', borrar: 'Borrar' };
  const titulo = `${cambiar_estado ? verbo_estado : verbos[accion]} ${modulo.singular}`;
  return <Modal transparent visible animationType="fade" onRequestClose={cerrar}>
    <View style={styles.overlay}>
      <ScrollView style={styles.dialog} keyboardShouldPersistTaps="handled">
        <View style={styles.content}>
          {!servicios && <Text style={styles.eyebrow}>ADMINISTRACIÓN</Text>}
          <Text accessibilityRole="header" style={styles.title}>{titulo}</Text>
          {borrar ? <Text style={styles.help}>
            ¿Quieres borrar «{nombre_registro}» (#{registro.id})? Esta acción es permanente.
            {catalogo === 'empleados' && ' También se eliminarán sus asistencias, incidencias, solicitudes, huellas, sesiones y registros de puerta y servicios.'}
            {servicios && ' Si tiene consumos registrados, puedes desactivarlo para conservar su historial.'}
          </Text> : null}
          {cambiar_estado && <Text style={styles.help}>¿Quieres {verbo_estado.toLowerCase()} «{nombre_registro}»?</Text>}
          {!borrar && catalogo === 'horarios' ? <Text style={styles.help}>
            Usa horas en formato de 24 horas. Para un solo periodo, deja vacías ambas horas del segundo.
          </Text> : null}
          {faltan_referencias ? <Text accessibilityRole={error_referencias ? 'alert' : undefined} style={styles.help}>
            {error_referencias || (referencias_vacias ? 'Primero registra al menos un área y un horario.' : 'Cargando áreas y horarios…')}
          </Text> : null}
          {error_referencias ? <BotonFormulario texto="Reintentar listas" ejecutar={() => {
            set_error_referencias('');
            set_intento(actual => actual + 1);
          }} /> : null}
          {usar_controles_nativos ? <View style={styles.serviceForm}>
            {!borrar && !cambiar_estado && formulario.map(({ campo, etiqueta, opciones, referencia, ...definicion }) => {
              const bloqueado = guardando || (cuenta_actual && ['rol', 'estado'].includes(campo));
              const cambiar = valor => set_valores(actual => ({ ...actual, [campo]: valor }));
              return <View key={campo} style={styles.field}>
                <Text style={styles.fieldLabel}>{etiqueta}</Text>
                {referencia ? <SelectorReferencia etiqueta={etiqueta} opciones={referencias?.[referencia] ?? []}
                  valor={valores[campo]} cambiar={cambiar} deshabilitado={bloqueado || !referencias} />
                : opciones ? <View style={styles.serviceActions}>
                  {opciones.map(([valor, texto]) => <BotonFormulario key={valor} texto={texto} seleccionado={valores[campo] === valor}
                    deshabilitado={bloqueado} ejecutar={() => cambiar(valor)} />)}
                </View> : <TextInput accessibilityLabel={etiqueta} style={[styles.fieldInput, campo === 'descripcion' && styles.descriptionInput]}
                  value={valores[campo]} editable={!bloqueado} placeholder={definicion.type === 'date' ? 'AAAA-MM-DD' : definicion.placeholder}
                  placeholderTextColor="#64748b" secureTextEntry={campo === 'password'}
                  autoCapitalize={campo === 'correo' || campo === 'password' ? 'none' : undefined}
                  autoCorrect={campo === 'correo' || campo === 'password' ? false : undefined}
                  autoComplete={definicion.autoComplete}
                  maxLength={definicion.maxLength} inputMode={definicion.inputMode} multiline={campo === 'descripcion'}
                  onChangeText={cambiar} />}
              </View>;
            })}
            {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
            <View style={styles.serviceActions}>
              <BotonFormulario texto="Cancelar" ejecutar={cerrar} deshabilitado={guardando} />
              <BotonFormulario texto={guardando ? 'Procesando…' : borrar ? 'Borrar definitivamente' : cambiar_estado ? verbo_estado : 'Guardar'}
                ejecutar={() => enviar()} deshabilitado={impedir_envio} principal peligro={borrar} />
            </View>
          </View> : <form onSubmit={enviar} style={html.form} autoComplete="off">
            {!borrar && <div style={html.grid}>
              {formulario.map(({ campo, etiqueta, opciones, referencia, ...definicion }) => {
                const lista = referencia ? referencias?.[referencia] ?? [] : opciones;
                const bloqueado = guardando || (referencia && !referencias) || (cuenta_actual && ['rol', 'estado'].includes(campo));
                const cambiar = (event) => {
                  const { value } = event.target;
                  set_valores(actual => ({ ...actual, [campo]: value }));
                };
                return <label key={campo} style={html.label}>
                  {etiqueta}
                  {lista ? <select style={html.input} value={valores[campo]} onChange={cambiar}
                    required={definicion.required} disabled={bloqueado}>
                    {referencia && <option value="">Seleccionar</option>}
                    {lista.map(([valor, nombre_opcion]) => <option key={valor} value={valor}>{nombre_opcion}</option>)}
                  </select> : <input {...definicion} style={html.input} value={valores[campo]} onChange={cambiar}
                    disabled={bloqueado} autoFocus={campo === 'nombre'} />}
                </label>;
              })}
            </div>}
            {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
            <div style={html.actions}>
              <button type="button" style={html.secondary} disabled={guardando} onClick={cerrar}>Cancelar</button>
              <button type="submit" disabled={impedir_envio}
                style={{ ...html.primary, backgroundColor: borrar ? '#b42333' : '#2563eb',
                  opacity: impedir_envio ? 0.55 : 1 }}>
                {guardando ? 'Procesando…' : borrar ? 'Borrar definitivamente' : 'Guardar'}
              </button>
            </div>
          </form>}
        </View>
      </ScrollView>
    </View>
  </Modal>;
}

export function SelectorReferencia({ etiqueta, opciones, valor, cambiar, deshabilitado }) {
  const [abierto, set_abierto] = useState(false);
  const actual = opciones.find(([id]) => id === valor);
  return <View style={styles.field}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${etiqueta}: ${actual?.[1] ?? 'Seleccionar'}`}
      accessibilityState={{ disabled: deshabilitado, expanded: abierto }} disabled={deshabilitado}
      onPress={() => set_abierto(!abierto)} style={[styles.fieldInput, styles.selector]}>
      <Text style={styles.fieldLabel}>{actual?.[1] ?? `Seleccionar ${etiqueta.toLowerCase()}`} ▾</Text>
    </Pressable>
    {abierto && opciones.map(([id, texto]) => <BotonFormulario key={id} texto={texto} seleccionado={id === valor}
      deshabilitado={deshabilitado} ejecutar={() => { cambiar(id); set_abierto(false); }} />)}
  </View>;
}

export function BotonFormulario({ texto, ejecutar, deshabilitado, seleccionado, principal, peligro }) {
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled: deshabilitado, selected: seleccionado }}
    disabled={deshabilitado} onPress={ejecutar}
    style={({ pressed }) => [styles.serviceButton, (principal || seleccionado) && styles.servicePrimary,
      peligro && styles.serviceDanger, (pressed || deshabilitado) && styles.serviceMuted]}>
    <Text style={[styles.fieldLabel, (principal || seleccionado) && styles.serviceWhite]}>{texto}</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(20,39,69,0.40)', padding: 16, alignItems: 'center', justifyContent: 'center' },
  dialog: { flexGrow: 0, width: '100%', maxWidth: 660, maxHeight: '94%', backgroundColor: '#fff', borderRadius: 22 },
  content: { padding: 24, gap: 12 },
  eyebrow: { color: '#2563eb', fontSize: 10, fontWeight: '700', letterSpacing: 1.3 },
  title: { color: '#142745', fontSize: 24, fontWeight: '800' },
  help: { color: '#51627a', fontSize: 14, lineHeight: 21 },
  error: { borderRadius: 10, padding: 12, backgroundColor: '#fef1f1', color: '#a61b30', fontSize: 13 },
  serviceForm: { gap: 14 },
  field: { gap: 6 },
  fieldLabel: { color: '#33435c', fontSize: 13, fontWeight: '600' },
  fieldInput: { minHeight: 44, borderRadius: 10, borderWidth: 1, borderColor: '#dbe5f5',
    backgroundColor: '#f8faff', color: '#142745', paddingHorizontal: 12, paddingVertical: 9, fontSize: 14 },
  selector: { justifyContent: 'center' },
  descriptionInput: { minHeight: 72, textAlignVertical: 'top' },
  serviceActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  serviceButton: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 10, backgroundColor: '#edf4ff' },
  servicePrimary: { backgroundColor: '#2563eb' },
  serviceDanger: { backgroundColor: '#b42333' },
  serviceWhite: { color: '#fff' },
  serviceMuted: { opacity: 0.55 },
});

const boton = { border: '1px solid transparent', borderRadius: 10, padding: '10px 14px', font: 'inherit', fontWeight: 600, cursor: 'pointer' };
const html = {
  form: { display: 'flex', flexDirection: 'column', gap: 16, marginTop: 4 },
  grid: { display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))' },
  label: { display: 'flex', flexDirection: 'column', gap: 6, color: '#33435c', fontSize: 13, fontWeight: 600 },
  input: { boxSizing: 'border-box', width: '100%', minHeight: 42, borderRadius: 10, border: '1px solid #dbe5f5',
    backgroundColor: '#f8faff', color: '#142745', padding: '8px 10px', font: 'inherit', fontWeight: 400 },
  actions: { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 },
  secondary: { ...boton, backgroundColor: '#edf4ff', color: '#2458c0' },
  primary: { ...boton, color: '#fff' },
};
