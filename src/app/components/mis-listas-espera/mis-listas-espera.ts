import { Component, OnInit, signal, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Router } from '@angular/router';
import {
  ItemListaEsperaPerfil,
  ListaEsperaService,
} from '../../services/lista-espera.service';

@Component({
  selector: 'app-mis-listas-espera',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './mis-listas-espera.html',
  styleUrls: ['./mis-listas-espera.css'],
})
export class MisListasEsperaComponent implements OnInit {
  private listaEsperaService = inject(ListaEsperaService);
  private router = inject(Router);

  listas = signal<ItemListaEsperaPerfil[]>([]);
  cargando = signal<boolean>(true);

  async ngOnInit(): Promise<void> {
    await this.cargar();
  }

  async cargar(): Promise<void> {
    this.cargando.set(true);
    try {
      const datos = await this.listaEsperaService.obtenerMisListasDeEspera();
      this.listas.set(datos);
    } finally {
      this.cargando.set(false);
    }
  }

  async salir(entradaId: string): Promise<void> {
    await this.listaEsperaService.cancelarEnListaEspera(entradaId);
    await this.cargar();
  }

  irAComprar(funcionId: string): void {
    this.router.navigate(['/seleccionar-asientos', funcionId]);
  }
}