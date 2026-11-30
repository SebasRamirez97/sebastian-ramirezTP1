import { Component, OnInit, inject, input, signal } from '@angular/core';
import { CommonModule, CurrencyPipe, DatePipe } from '@angular/common';
import { Router } from '@angular/router';
import { EntradasService, NotificacionCancelacionFuncion } from '../../services/entradas.services';

export interface FuncionSugeridaReubicacion {
  funcion_id: string;
  pelicula_id: string;
  sala_id: string;
  formato: string;
  idioma: string;
  fecha_inicio: string;
  fecha_fin: string;
  precio_pesos: number;
  precio_puntos: number;
  asientos_libres: number;
}

@Component({
  selector: 'app-notificaciones-cancelacion',
  standalone: true,
  imports: [CommonModule, CurrencyPipe, DatePipe],
  templateUrl: './notificaciones-cancelacion.html',
  styleUrl: './notificaciones-cancelacion.css',
})
export class NotificacionesCancelacionComponent implements OnInit {
  private entradasService = inject(EntradasService);
  private router = inject(Router);

  usuarioId = input.required<string>();

  notificaciones = signal<NotificacionCancelacionFuncion[]>([]);
  cargando = signal<boolean>(false);
  errorMsg = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    await this.cargarNotificaciones();
  }

  async cargarNotificaciones(): Promise<void> {
    const uid = this.usuarioId();
    if (!uid) return;

    this.cargando.set(true);
    this.errorMsg.set(null);

    try {
      const lista = await this.entradasService.obtenerNotificacionesCancelacion(uid);
      this.notificaciones.set(lista);
    } catch (err: any) {
      this.errorMsg.set(err?.message || 'No se pudieron cargar las notificaciones.');
    } finally {
      this.cargando.set(false);
    }
  }

  async marcarLeida(notif: NotificacionCancelacionFuncion): Promise<void> {
    if (notif.leida) return;
    try {
      await this.entradasService.marcarNotificacionCancelacionLeida(notif.id);
      this.notificaciones.update((actuales) =>
        actuales.map((item) => (item.id === notif.id ? { ...item, leida: true } : item)),
      );
    } catch (err: any) {
      this.errorMsg.set(err?.message || 'No se pudo actualizar el aviso.');
    }
  }

  async reubicarEnFuncion(
    notif: NotificacionCancelacionFuncion,
    funcionSugerida: FuncionSugeridaReubicacion,
  ): Promise<void> {
    if (!notif.leida) {
      await this.marcarLeida(notif);
    }

    // Ajustá la ruta '/seleccionar-asientos' si en tu router tiene otro path
    await this.router.navigate(['/seleccionar-asientos', funcionSugerida.funcion_id], {
      state: {
        usarCreditoReubicacion: true,
        montoCreditoDisponible: notif.monto_acreditado,
        notificacionCancelacionId: notif.id,
        funcionSugerida,
      },
    });
  }
}