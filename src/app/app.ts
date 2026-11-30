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

  avisoCancelacionGlobal = signal<NotificacionCancelacionFuncion | null>(null);

  private activarServiciosUsuario(userId: string): void {
    this.proximamenteService.iniciarMonitoreoGlobal(userId);
    void this.listaEsperaService.sincronizarTurnoNotificado();
    void this.listaEsperaService.iniciarEscuchaUsuario();
    void this.cargarCancelacionesPendientes(userId);
    this.iniciarEscuchaCancelaciones(userId);
  }

  private desactivarServiciosUsuario(): void {
    this.proximamenteService.detenerMonitoreoGlobal();
    this.listaEsperaService.detenerEscuchaUsuario();
    this.listaEsperaService.setTurnoNotificado(null);
    this.listaEsperaService.cerrarAvisoTurnoNotificado();
    this.detenerEscuchaCancelaciones();
    this.avisoCancelacionGlobal.set(null);
  }

  private async cargarCancelacionesPendientes(userId: string): Promise<void> {
    const { data, error } = await supabase
      .from('notificaciones_cancelacion_funcion')
      .select('*')
      .eq('usuario_id', userId)
      .eq('leida', false)
      .order('created_at', { ascending: false })
      .limit(1);

    if (!error && data && data.length > 0) {
      this.avisoCancelacionGlobal.set(data[0] as NotificacionCancelacionFuncion);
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
          filter: `usuario_id=eq.${userId}`,
        },
        (payload) => {
          const nuevaNotif = payload.new as NotificacionCancelacionFuncion | undefined;
          if (nuevaNotif && !nuevaNotif.leida) {
            this.avisoCancelacionGlobal.set(nuevaNotif);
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
    this.authSubscription?.unsubscribe();
    this.desactivarServiciosUsuario();
  }

  // 🔹 Método que llama el botón "Ir a comprar" del cartel flotante en app.html
  irACompraListaEspera(funcionId: string): void {
    this.listaEsperaService.cerrarAvisoTurnoNotificado();
    this.router.navigate(['/seleccionar-asientos', funcionId]);
  }

  mostrarSidebar(): boolean {
    const rutaActual = this.router.url;
    return !rutaActual.includes('/login') && !rutaActual.includes('/register');
  }
}