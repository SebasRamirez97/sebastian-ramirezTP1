import { Component, OnInit, signal, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FuncionesService } from '../../services/funciones';
import { EntradasService } from '../../services/entradas.services';
import { supabase } from '../../services/supabaseClient';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-lista-funciones',
  standalone: true,
  imports: [CommonModule, RouterLink],
  templateUrl: './lista-funciones.html',
  styleUrls: ['./lista-funciones.css']
})
export class ListaFuncionesComponent implements OnInit {
  private funcionesService = inject(FuncionesService);
  private entradasService = inject(EntradasService);

  funciones = signal<any[]>([]);
  cargando = signal<boolean>(true);
  procesandoId = signal<string | null>(null);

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

  async eliminar(funcion: any): Promise<void> {
    const nombrePeli = funcion.peliculas?.nombre || 'esta película';
    const confirmar = window.confirm(`¿Estás seguro de eliminar la función de ${nombrePeli}?`);

    if (confirmar) {
      try {
        this.procesandoId.set(funcion.id);
        await this.funcionesService.eliminarFuncion(funcion.id);
        this.funciones.update(lista => lista.filter(f => f.id !== funcion.id));
        alert('Función eliminada correctamente.');
      } catch (error: any) {
        alert(error.message);
      } finally {
        this.procesandoId.set(null);
      }
    }
  }

  async cancelarConCredito(funcion: any): Promise<void> {
    const nombrePeli = funcion.peliculas?.nombre || 'esta película';
    const confirmar = window.confirm(
      `¿Suspender la función de ${nombrePeli}? Se acreditará el total (entradas + candy) en créditos a los compradores, se liberarán las butacas y se les notificará.`
    );

    if (!confirmar) return;

    const motivoIngresado = window.prompt(
      'Motivo de la suspensión (opcional):',
      'Función suspendida por problemas técnicos en sala'
    );
    const motivo = (motivoIngresado || 'Función suspendida por problemas técnicos en sala').trim();

    try {
      this.procesandoId.set(funcion.id);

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

      // Si querés que la función también salga de la agenda tras cancelarla y acreditar:
      await this.funcionesService.eliminarFuncion(funcion.id);
      this.funciones.update(lista => lista.filter(f => f.id !== funcion.id));

      const afectadosCount = Array.isArray(resultado?.usuarios_afectados)
        ? resultado.usuarios_afectados.length
        : 0;
      const totalAcreditado = Number(resultado?.total_acreditado ?? 0).toFixed(2);
      const butacasLiberadas = resultado?.butacas_liberadas ?? 0;

      alert(
        `Función cancelada de forma atómica.\n` +
        `Usuarios acreditados: ${afectadosCount}\n` +
        `Total acreditado: $${totalAcreditado}\n` +
        `Butacas liberadas: ${butacasLiberadas}`
      );
    } catch (error: any) {
      alert(error?.message || 'Error al cancelar la función.');
    } finally {
      this.procesandoId.set(null);
    }
  }
}