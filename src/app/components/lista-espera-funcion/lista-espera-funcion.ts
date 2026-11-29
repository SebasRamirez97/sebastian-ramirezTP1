import { Component, Input, OnDestroy, OnInit, signal, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { EntradaListaEspera, ListaEsperaService } from '../../services/lista-espera.service';

@Component({
  selector: 'app-lista-espera-funcion',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './lista-espera-funcion.html',
  styleUrls: ['./lista-espera-funcion.css'],
})
export class ListaEsperaFuncionComponent implements OnInit, OnDestroy {
  @Input({ required: true }) funcionId!: string;
  @Input() cantidadAsientos = 1;

  listaEsperaService = inject(ListaEsperaService);
  private router = inject(Router);

  entrada = signal<EntradaListaEspera | null>(null);
  cargando = signal<boolean>(true);
  mensaje = signal<string | null>(null);

  private rtSub?: Subscription;

  async ngOnInit(): Promise<void> {
    await this.refrescarEstado();
    this.rtSub = this.listaEsperaService.observarCambiosFuncion(this.funcionId).subscribe(async () => {
      await this.refrescarEstado();
    });
  }

  ngOnDestroy(): void {
    this.rtSub?.unsubscribe();
  }

  async refrescarEstado(): Promise<void> {
    this.cargando.set(true);
    try {
      const actual = await this.listaEsperaService.obtenerEstadoUsuarioEnFuncion(this.funcionId);
      this.entrada.set(actual);
    } finally {
      this.cargando.set(false);
    }
  }

  async anotarse(): Promise<void> {
    this.mensaje.set(null);
    try {
      const creada = await this.listaEsperaService.anotarseEnListaEspera(this.funcionId, this.cantidadAsientos);
      this.entrada.set(creada);
      this.mensaje.set('Te anotaste en la lista de espera.');
    } catch (e: any) {
      this.mensaje.set(e.message);
    }
  }

  async salirDeEspera(): Promise<void> {
    const actual = this.entrada();
    if (!actual) return;
    await this.listaEsperaService.cancelarEnListaEspera(actual.id);
    this.entrada.set(null);
    this.mensaje.set('Saliste de la lista de espera.');
  }

  irAComprar(): void {
    this.router.navigate(['/seleccionar-asientos', this.funcionId]);
  }
}