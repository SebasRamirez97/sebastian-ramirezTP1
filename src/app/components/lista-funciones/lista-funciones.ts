import { Component, OnInit, signal, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { FuncionesService } from '../../services/funciones';
import { EntradasService } from '../../services/entradas.services';
import { supabase } from '../../services/supabaseClient';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-lista-funciones',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterLink],
  templateUrl: './lista-funciones.html',
  styleUrls: ['./lista-funciones.css'],
})
export class ListaFuncionesComponent implements OnInit {
  private funcionesService = inject(FuncionesService);
  private entradasService = inject(EntradasService);

  funciones = signal<any[]>([]);
  cargando = signal<boolean>(true);
  procesandoId = signal<string | null>(null);

  // Modal de aviso
  tituloModal = signal<string>('Aviso');
  mensajeModal = signal<string | null>(null);

  // Modal de confirmación de cancelación con motivo
  funcionACancelar = signal<any | null>(null);
  motivoSuspension = signal<string>('Función suspendida por problemas técnicos en sala');

  ngOnInit(): void {
    this.cargarTodasLasFunciones();
  }

  async cargarTodasLasFunciones(): Promise<void> {
    try {
      this.cargando.set(true);
      const data = await this.funcionesService.getFunciones();
      this.funciones.set(data || []);
    } catch (error) {
      console.error('Error al cargar la agenda de funciones:', error);
    } finally {
      this.cargando.set(false);
    }
  }

  trackByFuncion(index: number, funcion: any): string {
    return funcion.id;
  }

  cancelarConCredito(funcion: any): void {
    if (!funcion?.id || this.procesandoId()) return;
    this.motivoSuspension.set('Función suspendida por problemas técnicos en sala');
    this.funcionACancelar.set(funcion);
  }

  cerrarModalCancelacion(): void {
    if (this.procesandoId()) return;
    this.funcionACancelar.set(null);
  }

  async confirmarCancelacionConCredito(): Promise<void> {
    const funcion = this.funcionACancelar();
    if (!funcion?.id || this.procesandoId()) return;

    const motivo =
      (this.motivoSuspension() || '').trim() ||
      'Función suspendida por problemas técnicos en sala';

    try {
      this.procesandoId.set(funcion.id);
      this.funcionACancelar.set(null);

      const { data: authData } = await supabase.auth.getUser();
      const usuarioActual = {
        id: authData?.user?.id ?? null,
        email: authData?.user?.email ?? null,
      };

      const resultado = await this.entradasService.cancelarFuncionCompleta(
        funcion.id,
        motivo,
        usuarioActual,
      );

      await this.funcionesService.eliminarFuncion(funcion.id);
      this.funciones.update((lista) => lista.filter((f) => f.id !== funcion.id));

      const afectadosCount = Array.isArray(resultado?.usuarios_afectados)
        ? resultado.usuarios_afectados.length
        : 0;
      const totalAcreditado = Number(resultado?.total_acreditado ?? 0).toFixed(2);
      const butacasLiberadas = resultado?.butacas_liberadas ?? 0;

      this.abrirModal(
        `Usuarios acreditados: ${afectadosCount}\n` +
          `Total acreditado: $${totalAcreditado}\n` +
          `Butacas liberadas: ${butacasLiberadas}`,
        'Función cancelada de forma atómica',
      );
    } catch (error: any) {
      this.abrirModal(error?.message || 'Error al cancelar la función.', 'Error');
    } finally {
      this.procesandoId.set(null);
    }
  }

  abrirModal(mensaje: string, titulo = 'Aviso'): void {
    this.tituloModal.set(titulo);
    this.mensajeModal.set(mensaje);
  }

  cerrarModal(): void {
    this.mensajeModal.set(null);
  }
}