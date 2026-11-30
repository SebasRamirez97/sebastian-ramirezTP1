import { Injectable, signal, computed, OnDestroy, inject } from '@angular/core';
import { Router } from '@angular/router';
import { Observable } from 'rxjs';
import { supabase } from './supabaseClient';

export type EstadoListaEspera = 'en_espera' | 'notificado' | 'comprado' | 'expirado' | 'cancelado';

export interface EntradaListaEspera {
  id: string;
  funcion_id: string;
  usuario_id: string;
  cantidad_asientos: number;
  estado: EstadoListaEspera;
  notificado_en: string | null;
  expira_en: string | null;
  created_at: string;
}

export interface ItemListaEsperaPerfil {
  id: string;
  funcion_id: string;
  cantidad_asientos: number;
  estado: EstadoListaEspera;
  notificado_en: string | null;
  expira_en: string | null;
  created_at: string;
  posicion: number;
  total_en_espera: number;
  pelicula_nombre?: string;
  fecha_inicio?: string | null;
  sala_nombre?: string;
}

export interface ResumenEsperaFuncionAdmin {
  funcion_id: string;
  total_activos: number;
  en_espera: number;
  notificados: number;
  pelicula_nombre?: string;
  fecha_inicio?: string | null;
  sala_nombre?: string;
}

@Injectable({
  providedIn: 'root',
})
export class ListaEsperaService implements OnDestroy {
  private router = inject(Router);

  // 🔹 Segundos de prueba para sincronizar con `expira_en` en la base.
  // Poné `null` para usar los 15 minutos que define por defecto la función SQL en Supabase.
  duracionTurnoSegundos = signal<number | null>(60);

  // 🔹 Turno actualmente notificado para el usuario logueado
  turnoNotificado = signal<EntradaListaEspera | null>(null);
  tiempoRestanteTexto = signal<string>('01:00');
  tieneTurnoNotificado = computed<boolean>(() => {
    const turno = this.turnoNotificado();
    return !!turno && turno.estado === 'notificado' && !!turno.expira_en;
  });

  // 🔹 Aviso / toast en pantalla cuando el turno cambia a 'notificado'
  avisoTurnoNotificado = signal<EntradaListaEspera | null>(null);
  private ultimoIdNotificadoAvisado: string | null = null;

  private turnoIdActivo: string | null = null;
  private expiraMsActivo: number | null = null;
  private timerId?: ReturnType<typeof setInterval>;
  private pollId?: ReturnType<typeof setInterval>;
  private usuarioCanalSub?: { unsubscribe: () => void };

  constructor() {
    void this.procesarTurnosVencidosEnBase();
    void this.sincronizarTurnoNotificado();
    void this.iniciarEscuchaUsuario();
    this.iniciarPollingTurno();
  }

  ngOnDestroy(): void {
    this.detenerTimer();
    this.detenerEscuchaUsuario();
    this.detenerPollingTurno();
  }

  private obtenerTextoInicial(): string {
    const segPrueba = this.duracionTurnoSegundos();
    const total = segPrueba !== null && segPrueba > 0 ? segPrueba : 15 * 60;
    const min = String(Math.floor(total / 60)).padStart(2, '0');
    const seg = String(total % 60).padStart(2, '0');
    return `${min}:${seg}`;
  }

  /**
   * Si hay un tiempo de prueba configurado en Angular, ajusta `expira_en` del turno
   * recién notificado en la base para que base y cliente compartan la misma hora de expiración.
   */
  private async aplicarDuracionPruebaEnBase(entradaId: string | null): Promise<void> {
    const segPrueba = this.duracionTurnoSegundos();
    if (!entradaId || segPrueba === null || segPrueba <= 0) return;

    const ahoraMs = Date.now();
    const nuevaExpiraIso = new Date(ahoraMs + segPrueba * 1000).toISOString();

    await supabase
      .from('lista_espera_funciones')
      .update({
        notificado_en: new Date(ahoraMs).toISOString(),
        expira_en: nuevaExpiraIso,
      })
      .eq('id', entradaId)
      .eq('estado', 'notificado');
  }

  async procesarTurnosVencidosEnBase(): Promise<void> {
    const ahoraIso = new Date().toISOString();

    const { data: vencidos, error } = await supabase
      .from('lista_espera_funciones')
      .select('id, funcion_id')
      .eq('estado', 'notificado')
      .lte('expira_en', ahoraIso);

    if (error || !vencidos?.length) return;

    const idsVencidos = vencidos.map((v) => v.id);
    const funcionesAfectadas = [...new Set(vencidos.map((v) => v.funcion_id))];

    await supabase
      .from('lista_espera_funciones')
      .update({ estado: 'expirado' })
      .in('id', idsVencidos)
      .eq('estado', 'notificado');

    for (const funcionId of funcionesAfectadas) {
      await this.notificarSiguienteEnFila(funcionId);
    }
  }

  iniciarPollingTurno(): void {
    this.detenerPollingTurno();
    this.pollId = setInterval(() => {
      void this.procesarTurnosVencidosEnBase();
      void this.sincronizarTurnoNotificado();
    }, 5000);
  }

  detenerPollingTurno(): void {
    if (this.pollId) {
      clearInterval(this.pollId);
      this.pollId = undefined;
    }
  }

  async sincronizarTurnoNotificado(): Promise<EntradaListaEspera | null> {
    const { data: authData } = await supabase.auth.getUser();
    const userId = authData?.user?.id;
    if (!userId) {
      this.setTurnoNotificado(null);
      return null;
    }

    const { data, error } = await supabase
      .from('lista_espera_funciones')
      .select('*')
      .eq('usuario_id', userId)
      .eq('estado', 'notificado')
      .order('expira_en', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (error) {
      console.error('Error al sincronizar turno notificado:', error.message);
      return null;
    }

    const entrada = (data as EntradaListaEspera) || null;
    this.setTurnoNotificado(entrada);
    return entrada;
  }

  setTurnoNotificado(entrada: EntradaListaEspera | null): void {
    if (!entrada || entrada.estado !== 'notificado' || !entrada.expira_en) {
      this.turnoIdActivo = null;
      this.expiraMsActivo = null;
      this.turnoNotificado.set(null);
      this.tiempoRestanteTexto.set(this.obtenerTextoInicial());
      this.detenerTimer();
      return;
    }

    const expiraMsDesdeBase = new Date(entrada.expira_en).getTime();

    this.turnoNotificado.set(entrada);
    this.dispararAvisoNuevoTurno(entrada);

    // Si ya contamos este mismo turno y `expira_en` no cambió, mantenemos el interval sin reiniciarlo
    if (
      this.turnoIdActivo === entrada.id &&
      this.expiraMsActivo === expiraMsDesdeBase &&
      this.timerId
    ) {
      return;
    }

    this.turnoIdActivo = entrada.id;
    this.expiraMsActivo = expiraMsDesdeBase;
    this.arrancarTimer(entrada, expiraMsDesdeBase);
  }

  private arrancarTimer(entrada: EntradaListaEspera, expiraMs: number): void {
    this.detenerTimer();

    const tick = async () => {
      const diffMs = expiraMs - Date.now();
      if (diffMs <= 0) {
        this.tiempoRestanteTexto.set('00:00');
        this.detenerTimer();
        this.turnoIdActivo = null;
        this.expiraMsActivo = null;

        if (entrada.id) {
          await supabase
            .from('lista_espera_funciones')
            .update({ estado: 'expirado' })
            .eq('id', entrada.id)
            .eq('estado', 'notificado');
        }

        await this.notificarSiguienteEnFila(entrada.funcion_id);
        await this.sincronizarTurnoNotificado();
        this.redirigirSiEstaEnFlujoCompra();
        return;
      }

      const totalSeg = Math.floor(diffMs / 1000);
      const min = String(Math.floor(totalSeg / 60)).padStart(2, '0');
      const seg = String(totalSeg % 60).padStart(2, '0');
      this.tiempoRestanteTexto.set(`${min}:${seg}`);
    };

    void tick();
    this.timerId = setInterval(() => {
      void tick();
    }, 1000);
  }

  private detenerTimer(): void {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = undefined;
    }
  }

  private redirigirSiEstaEnFlujoCompra(): void {
    const urlActual = this.router.url || '';
    const estaEnFlujoCompra =
      urlActual.includes('/seleccionar-asientos') ||
      urlActual.includes('/candybar') ||
      urlActual.includes('/checkout');

    if (estaEnFlujoCompra) {
      this.cerrarAvisoTurnoNotificado();
      void this.router.navigate(['/home']);
    }
  }

  async anotarseEnListaEspera(
    funcionId: string,
    cantidadAsientos = 1,
  ): Promise<EntradaListaEspera> {
    const { data: authData, error: authError } = await supabase.auth.getUser();
    const userId = authData?.user?.id;

    if (authError || !userId) {
      throw new Error('Debés iniciar sesión para sumarte a la lista de espera.');
    }

    const { data: existente, error: consultaError } = await supabase
      .from('lista_espera_funciones')
      .select('*')
      .eq('funcion_id', funcionId)
      .eq('usuario_id', userId)
      .in('estado', ['en_espera', 'notificado'])
      .maybeSingle();

    if (consultaError) {
      throw new Error(`Error al verificar lista de espera: ${consultaError.message}`);
    }

    if (existente) {
      if (existente.estado === 'notificado') {
        this.setTurnoNotificado(existente as EntradaListaEspera);
      }
      return existente as EntradaListaEspera;
    }

    const { data, error } = await supabase
      .from('lista_espera_funciones')
      .insert({
        funcion_id: funcionId,
        usuario_id: userId,
        cantidad_asientos: Math.max(1, Number(cantidadAsientos) || 1),
        estado: 'en_espera',
      })
      .select('*')
      .single();

    if (error) {
      throw new Error(`No se pudo sumar a la lista de espera: ${error.message}`);
    }

    return data as EntradaListaEspera;
  }

  async obtenerEstadoUsuarioEnFuncion(funcionId: string): Promise<EntradaListaEspera | null> {
    const { data: authData } = await supabase.auth.getUser();
    const userId = authData?.user?.id;
    if (!userId) return null;

    const { data, error } = await supabase
      .from('lista_espera_funciones')
      .select('*')
      .eq('funcion_id', funcionId)
      .eq('usuario_id', userId)
      .in('estado', ['en_espera', 'notificado'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      throw new Error(`Error al consultar tu turno en lista de espera: ${error.message}`);
    }

    const entrada = (data as EntradaListaEspera) || null;
    if (entrada?.estado === 'notificado') {
      this.setTurnoNotificado(entrada);
    } else if (this.turnoNotificado()?.funcion_id === funcionId) {
      this.setTurnoNotificado(null);
    }

    return entrada;
  }

  async cancelarEnListaEspera(entradaId: string): Promise<void> {
    const { data: filaActual } = await supabase
      .from('lista_espera_funciones')
      .select('funcion_id, estado')
      .eq('id', entradaId)
      .maybeSingle();

    const { error } = await supabase
      .from('lista_espera_funciones')
      .update({ estado: 'cancelado' })
      .eq('id', entradaId);

    if (error) {
      throw new Error(`Error al salir de la lista de espera: ${error.message}`);
    }

    if (this.turnoNotificado()?.id === entradaId) {
      this.setTurnoNotificado(null);
    }

    if (filaActual?.funcion_id && filaActual.estado === 'notificado') {
      await this.notificarSiguienteEnFila(filaActual.funcion_id);
    }
  }

  async procesarCompraCompleta(funcionId: string): Promise<void> {
    if (!funcionId) return;

    const { data: authData } = await supabase.auth.getUser();
    const userId = authData?.user?.id || null;

    const { error } = await supabase.rpc('procesar_compra_lista_espera', {
      p_funcion_id: funcionId,
      p_usuario_id: userId,
    });

    if (error) {
      throw new Error(`Error al procesar compra en lista de espera: ${error.message}`);
    }

    if (this.turnoNotificado()?.funcion_id === funcionId) {
      this.setTurnoNotificado(null);
    }
  }

  async notificarSiguienteEnFila(funcionId: string): Promise<string | null> {
    if (!funcionId) return null;

    const { data, error } = await supabase.rpc('notificar_siguiente_lista_espera', {
      p_funcion_id: funcionId,
    });

    if (error) {
      throw new Error(`Error al notificar siguiente en lista de espera: ${error.message}`);
    }

    const siguienteId = (data as string) || null;
    if (siguienteId) {
      await this.aplicarDuracionPruebaEnBase(siguienteId);
    }

    return siguienteId;
  }

  async contarActivosEnFunciones(funcionIds: string[]): Promise<Record<string, number>> {
    const mapa: Record<string, number> = {};
    if (!funcionIds.length) return mapa;

    const { data, error } = await supabase
      .from('lista_espera_funciones')
      .select('funcion_id')
      .in('funcion_id', funcionIds)
      .in('estado', ['en_espera', 'notificado']);

    if (!error) {
      for (const row of data || []) {
        mapa[row.funcion_id] = (mapa[row.funcion_id] || 0) + 1;
      }
    }
    return mapa;
  }

  async obtenerMisListasDeEspera(): Promise<ItemListaEsperaPerfil[]> {
    const { data: authData } = await supabase.auth.getUser();
    const userId = authData?.user?.id;
    if (!userId) return [];

    let filas: ItemListaEsperaPerfil[] = [];

    const { data: rpcData, error: rpcError } = await supabase.rpc(
      'obtener_mi_posicion_lista_espera',
      { p_usuario_id: userId },
    );

    if (!rpcError && Array.isArray(rpcData)) {
      filas = rpcData as ItemListaEsperaPerfil[];
    } else {
      const { data: misFilas, error } = await supabase
        .from('lista_espera_funciones')
        .select('*')
        .eq('usuario_id', userId)
        .in('estado', ['notificado', 'en_espera'])
        .order('created_at', { ascending: false });

      if (error) {
        throw new Error(`Error al cargar tus listas de espera: ${error.message}`);
      }

      const listaUsuario = (misFilas || []) as EntradaListaEspera[];
      if (listaUsuario.length === 0) return [];

      const funcionIds = [...new Set(listaUsuario.map((f) => f.funcion_id))];
      const { data: colas } = await supabase
        .from('lista_espera_funciones')
        .select('id, funcion_id, estado, created_at')
        .in('funcion_id', funcionIds)
        .in('estado', ['notificado', 'en_espera']);

      filas = listaUsuario.map((item) => {
        const colaFuncion = [...(colas || [])]
          .filter((c) => c.funcion_id === item.funcion_id)
          .sort((a, b) => {
            const prioA = a.estado === 'notificado' ? 0 : 1;
            const prioB = b.estado === 'notificado' ? 0 : 1;
            if (prioA !== prioB) return prioA - prioB;
            return new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
          });

        const idx = colaFuncion.findIndex((c) => c.id === item.id);
        return {
          ...item,
          posicion: idx >= 0 ? idx + 1 : 1,
          total_en_espera: Math.max(1, colaFuncion.length),
        };
      });
    }

    if (filas.length === 0) return [];
    return this.enriquecerConDatosFuncion(filas);
  }

  async obtenerResumenAdminPorFuncion(): Promise<ResumenEsperaFuncionAdmin[]> {
    let resumen: ResumenEsperaFuncionAdmin[] = [];

    const { data: rpcData, error: rpcError } = await supabase.rpc(
      'resumen_lista_espera_por_funcion',
    );

    if (!rpcError && Array.isArray(rpcData)) {
      resumen = rpcData as ResumenEsperaFuncionAdmin[];
    } else {
      const { data: filas, error } = await supabase
        .from('lista_espera_funciones')
        .select('funcion_id, estado')
        .in('estado', ['en_espera', 'notificado']);

      if (error) {
        throw new Error(`Error al cargar resumen de lista de espera: ${error.message}`);
      }

      const mapa = new Map<string, ResumenEsperaFuncionAdmin>();
      for (const row of filas || []) {
        const actual = mapa.get(row.funcion_id) || {
          funcion_id: row.funcion_id,
          total_activos: 0,
          en_espera: 0,
          notificados: 0,
        };
        actual.total_activos += 1;
        if (row.estado === 'en_espera') actual.en_espera += 1;
        if (row.estado === 'notificado') actual.notificados += 1;
        mapa.set(row.funcion_id, actual);
      }
      resumen = Array.from(mapa.values());
    }

    if (resumen.length === 0) return [];
    return this.enriquecerConDatosFuncion(resumen);
  }

  private async enriquecerConDatosFuncion<T extends { funcion_id: string }>(
    items: T[],
  ): Promise<
    (T & { pelicula_nombre: string; fecha_inicio: string | null; sala_nombre: string })[]
  > {
    const funcionIds = [...new Set(items.map((i) => i.funcion_id).filter(Boolean))];
    if (funcionIds.length === 0) {
      return items.map((i) => ({
        ...i,
        pelicula_nombre: 'Película',
        fecha_inicio: null,
        sala_nombre: 'Sala',
      }));
    }

    const { data: funcionesData } = await supabase
      .from('funciones')
      .select('id, fecha_inicio, salas(nombre), peliculas(nombre)')
      .in('id', funcionIds);

    const mapaFunciones = new Map<string, any>();
    for (const fn of funcionesData || []) {
      mapaFunciones.set(fn.id, fn);
    }

    return items.map((item) => {
      const fn = mapaFunciones.get(item.funcion_id);
      const peli = Array.isArray(fn?.peliculas) ? fn.peliculas[0] : fn?.peliculas;
      const sala = Array.isArray(fn?.salas) ? fn.salas[0] : fn?.salas;
      return {
        ...item,
        pelicula_nombre: peli?.nombre || 'Película',
        fecha_inicio: fn?.fecha_inicio || null,
        sala_nombre: sala?.nombre || 'Sala',
      };
    });
  }

  observarCambiosFuncion(funcionId: string): Observable<EntradaListaEspera> {
    return new Observable<EntradaListaEspera>((subscriber) => {
      const channel = supabase
        .channel(`lista-espera-${funcionId}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'lista_espera_funciones',
            filter: `funcion_id=eq.${funcionId}`,
          },
          (payload) => {
            const registro = (payload.new || payload.old) as EntradaListaEspera;
            if (registro) {
              subscriber.next(registro);
            }
          },
        )
        .subscribe();

      return () => {
        supabase.removeChannel(channel);
      };
    });
  }

  async solicitarPermisoNotificacionesPush(): Promise<NotificationPermission | 'unsupported'> {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return 'unsupported';
    }
    if (Notification.permission === 'granted') {
      return 'granted';
    }
    if (Notification.permission === 'denied') {
      return 'denied';
    }
    return await Notification.requestPermission();
  }

  private dispararAvisoNuevoTurno(entrada: EntradaListaEspera): void {
    if (entrada.estado !== 'notificado') return;
    if (this.ultimoIdNotificadoAvisado === entrada.id) return;

    this.ultimoIdNotificadoAvisado = entrada.id;
    this.avisoTurnoNotificado.set(entrada);

    if (typeof window !== 'undefined' && 'Notification' in window) {
      if (Notification.permission === 'granted') {
        const notif = new Notification('¡Se liberaron butacas en tu función!', {
          body: 'Tenés tiempo limitado para completar tu compra antes de que el turno pase al siguiente en la fila.',
          tag: `lista-espera-${entrada.id}`,
        });

        notif.onclick = () => {
          window.focus();
          notif.close();
        };
      }
    }
  }

  async iniciarEscuchaUsuario(): Promise<void> {
    const { data: authData } = await supabase.auth.getUser();
    const userId = authData?.user?.id;
    if (!userId) return;

    this.detenerEscuchaUsuario();

    const channel = supabase
      .channel(`lista-espera-usuario-${userId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'lista_espera_funciones',
          filter: `usuario_id=eq.${userId}`,
        },
        async (payload) => {
          const registro = payload.new as EntradaListaEspera | undefined;
          if (registro?.estado === 'notificado') {
            this.setTurnoNotificado(registro);
          } else if (this.turnoNotificado()?.id === registro?.id) {
            await this.sincronizarTurnoNotificado();
          }
        },
      )
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.warn('Canal Realtime lista de espera estado:', status);
        }
      });

    this.usuarioCanalSub = {
      unsubscribe: () => {
        void supabase.removeChannel(channel);
      },
    };
  }

  detenerEscuchaUsuario(): void {
    this.usuarioCanalSub?.unsubscribe();
    this.usuarioCanalSub = undefined;
  }

  cerrarAvisoTurnoNotificado(): void {
    this.avisoTurnoNotificado.set(null);
  }
}