import { Component, OnInit, OnDestroy, inject, signal } from '@angular/core';
import { RouterOutlet, Router } from '@angular/router';
import { CommonModule, CurrencyPipe, DatePipe } from '@angular/common';
import { SidebarComponent } from './components/sidebar/sidebar.component';
import { supabase } from './services/supabaseClient';
import { ProximamenteService } from './services/proximamente.service';
import { ListaEsperaService } from './services/lista-espera.service';
import { NotificacionCancelacionFuncion } from './services/entradas.services';
import { FuncionSugeridaReubicacion } from './components/notificaciones-cancelacion/notificaciones-cancelacion';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, RouterOutlet, SidebarComponent, CurrencyPipe, DatePipe],
  templateUrl: './app.html',
  styleUrls: ['./app.css']
})
export class AppComponent implements OnInit, OnDestroy {
  private router = inject(Router);
  private proximamenteService = inject(ProximamenteService);
  listaEsperaService = inject(ListaEsperaService);

  private authSubscription: { unsubscribe: () => void } | null = null;
  private cancelacionCanalSub: { unsubscribe: () => void } | null = null;
  private pollingCancelacionesId: ReturnType<typeof setInterval> | null = null;
  private idsNotificadosNavegador = new Set<string>();
  private usuarioActivoId: string | null = null;

  sidebarVisible = signal<boolean>(true);
  avisoCancelacionGlobal = signal<NotificacionCancelacionFuncion | null>(null);

  private onVisibilityChange = (): void => {
    if (document.visibilityState === 'visible' && this.usuarioActivoId) {
      void this.cargarCancelacionesPendientes(this.usuarioActivoId);
    }
  };

  toggleSidebar(): void {
    this.sidebarVisible.update((actual) => !actual);
  }

  private activarServiciosUsuario(userId: string): void {
    if (this.usuarioActivoId === userId && this.cancelacionCanalSub) {
      void this.cargarCancelacionesPendientes(userId);
      void this.listaEsperaService.sincronizarTurnoNotificado();
      return;
    }

    this.usuarioActivoId = userId;
    this.proximamenteService.iniciarMonitoreoGlobal(userId);
    void this.listaEsperaService.sincronizarTurnoNotificado();
    void this.listaEsperaService.iniciarEscuchaUsuario();
    void this.cargarCancelacionesPendientes(userId);
    this.iniciarEscuchaCancelaciones(userId);
    this.iniciarPollingCancelaciones(userId);
  }

  private desactivarServiciosUsuario(): void {
    this.usuarioActivoId = null;
    this.detenerPollingCancelaciones();
    this.proximamenteService.detenerMonitoreoGlobal();
    this.listaEsperaService.detenerEscuchaUsuario();
    this.listaEsperaService.setTurnoNotificado(null);
    this.listaEsperaService.cerrarAvisoTurnoNotificado();
    this.detenerEscuchaCancelaciones();
    this.avisoCancelacionGlobal.set(null);
  }

  private iniciarPollingCancelaciones(userId: string): void {
    this.detenerPollingCancelaciones();
    this.pollingCancelacionesId = setInterval(() => {
      if (this.usuarioActivoId === userId) {
        void this.cargarCancelacionesPendientes(userId);
      }
    }, 10000);
  }

  private detenerPollingCancelaciones(): void {
    if (this.pollingCancelacionesId) {
      clearInterval(this.pollingCancelacionesId);
      this.pollingCancelacionesId = null;
    }
  }

  private async enriquecerSugerenciasSiFaltan(
    notif: NotificacionCancelacionFuncion,
  ): Promise<NotificacionCancelacionFuncion> {
    if (Array.isArray(notif.funciones_sugeridas) && notif.funciones_sugeridas.length > 0) {
      return notif;
    }

    if (!notif.pelicula_id) {
      return { ...notif, funciones_sugeridas: [] };
    }

    const ahoraIso = new Date().toISOString();
    let query = supabase
      .from('funciones')
      .select('id, pelicula_id, sala_id, formato, idioma, fecha_inicio, fecha_fin, precio_pesos, precio_puntos')
      .eq('pelicula_id', notif.pelicula_id)
      .gt('fecha_inicio', ahoraIso)
      .order('fecha_inicio', { ascending: true });

    if (notif.funcion_cancelada_id) {
      query = query.neq('id', notif.funcion_cancelada_id);
    }

    const { data: funcionesAlt, error } = await query;
    if (error || !funcionesAlt?.length) {
      return { ...notif, funciones_sugeridas: [] };
    }

    const resultados = await Promise.all(
      funcionesAlt.map(async (fn) => {
        const { count } = await supabase
          .from('entradas')
          .select('id', { count: 'exact', head: true })
          .eq('funcion_id', fn.id)
          .neq('estado', 'disponible');

        const ocupados = count ?? 0;
        const libres = Math.max(0, 518 - ocupados);

        if (libres <= 0) return null;

        return {
          funcion_id: fn.id,
          pelicula_id: fn.pelicula_id,
          sala_id: fn.sala_id,
          formato: fn.formato,
          idioma: fn.idioma,
          fecha_inicio: fn.fecha_inicio,
          fecha_fin: fn.fecha_fin,
          precio_pesos: Number(fn.precio_pesos ?? 0),
          precio_puntos: Number(fn.precio_puntos ?? 0),
          asientos_libres: libres,
        } as FuncionSugeridaReubicacion;
      }),
    );

    const sugerencias = resultados.filter(
      (item): item is FuncionSugeridaReubicacion => item !== null,
    );

    return {
      ...notif,
      funciones_sugeridas: sugerencias,
    };
  }

  private async mostrarNotificacionNavegador(
    titulo: string,
    cuerpo: string,
    tag: string,
    onClickCallback?: () => void,
  ): Promise<void> {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      return;
    }

    let permiso = Notification.permission;
    if (permiso === 'default') {
      permiso = await Notification.requestPermission();
    }

    if (permiso === 'granted') {
      const notif = new Notification(titulo, {
        body: cuerpo,
        tag,
      });

      notif.onclick = () => {
        window.focus();
        notif.close();
        onClickCallback?.();
      };
    }
  }

  private emitirNotificacionSistemaCancelacion(notif: NotificacionCancelacionFuncion): void {
    if (!notif?.id || this.idsNotificadosNavegador.has(notif.id)) return;
    this.idsNotificadosNavegador.add(notif.id);

    const monto = Number(notif.monto_acreditado ?? 0).toFixed(2);
    const cantSugerencias = Array.isArray(notif.funciones_sugeridas)
      ? notif.funciones_sugeridas.length
      : 0;
    const extraSugerencia =
      cantSugerencias > 0
        ? ` Hay ${cantSugerencias} función(es) alternativa(s) para reubicarte.`
        : '';

    void this.mostrarNotificacionNavegador(
      '⚠️ Función suspendida — Crédito acreditado',
      `${notif.motivo}. Se acreditaron $${monto} en tu cuenta.${extraSugerencia}`,
      `cancelacion-${notif.id}`,
      () => {
        this.avisoCancelacionGlobal.set(notif);
      },
    );
  }

  private async cargarCancelacionesPendientes(userId: string): Promise<void> {
    const { data, error } = await supabase
      .from('notificaciones_cancelacion_funcion')
      .select('*')
      .eq('usuario_id', userId)
      .eq('leida', false)
      .order('created_at', { ascending: false })
      .limit(1);

    if (error) {
      console.error('Error al cargar cancelaciones pendientes:', error.message);
      return;
    }

    if (data && data.length > 0) {
      const notifCompleta = await this.enriquecerSugerenciasSiFaltan(
        data[0] as NotificacionCancelacionFuncion,
      );
      if (!this.avisoCancelacionGlobal()) {
        this.avisoCancelacionGlobal.set(notifCompleta);
      }
      this.emitirNotificacionSistemaCancelacion(notifCompleta);
    }
  }

  private iniciarEscuchaCancelaciones(userId: string): void {
    this.detenerEscuchaCancelaciones();

    const channel = supabase
      .channel(`notificaciones-cancelacion-${userId}`)
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'notificaciones_cancelacion_funcion',
        },
        async (payload) => {
          const nuevaNotif = payload.new as NotificacionCancelacionFuncion | undefined;
          if (!nuevaNotif || nuevaNotif.usuario_id !== userId || nuevaNotif.leida) {
            return;
          }

          this.avisoCancelacionGlobal.set(nuevaNotif);
          this.emitirNotificacionSistemaCancelacion(nuevaNotif);

          const notifCompleta = await this.enriquecerSugerenciasSiFaltan(nuevaNotif);
          if (this.avisoCancelacionGlobal()?.id === nuevaNotif.id) {
            this.avisoCancelacionGlobal.set(notifCompleta);
          }
        },
      )
      .subscribe((status) => {
        if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
          console.warn('Canal Realtime cancelación de función estado:', status);
        }
      });

    this.cancelacionCanalSub = {
      unsubscribe: () => {
        void supabase.removeChannel(channel);
      },
    };
  }

  private detenerEscuchaCancelaciones(): void {
    this.cancelacionCanalSub?.unsubscribe();
    this.cancelacionCanalSub = null;
  }

  async cerrarAvisoCancelacion(marcarLeida = true): Promise<void> {
    const actual = this.avisoCancelacionGlobal();
    this.avisoCancelacionGlobal.set(null);

    if (actual && marcarLeida && !actual.leida) {
      await supabase
        .from('notificaciones_cancelacion_funcion')
        .update({ leida: true })
        .eq('id', actual.id);
    }
  }

  async reubicarDesdeAvisoGlobal(
    notif: NotificacionCancelacionFuncion,
    funcionSugerida: FuncionSugeridaReubicacion,
  ): Promise<void> {
    await this.cerrarAvisoCancelacion(true);
    await this.router.navigate(['/seleccionar-asientos', funcionSugerida.funcion_id], {
      state: {
        usarCreditoReubicacion: true,
        montoCreditoDisponible: notif.monto_acreditado,
        notificacionCancelacionId: notif.id,
        funcionSugerida,
      },
    });
  }

  async ngOnInit(): Promise<void> {
    document.addEventListener('visibilitychange', this.onVisibilityChange);

    const { data } = await supabase.auth.getUser();
    if (data?.user?.id) {
      this.activarServiciosUsuario(data.user.id);
    }

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
      const userId = session?.user?.id;
      if (userId) {
        this.activarServiciosUsuario(userId);
      } else {
        this.desactivarServiciosUsuario();
      }
    });

    this.authSubscription = authListener.subscription;
  }

  ngOnDestroy(): void {
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    this.authSubscription?.unsubscribe();
    this.desactivarServiciosUsuario();
  }

  irACompraListaEspera(funcionId: string): void {
    this.listaEsperaService.cerrarAvisoTurnoNotificado();
    this.router.navigate(['/seleccionar-asientos', funcionId]);
  }

  mostrarSidebar(): boolean {
    const rutaActual = this.router.url;
    return !rutaActual.includes('/login') && !rutaActual.includes('/register');
  }
}