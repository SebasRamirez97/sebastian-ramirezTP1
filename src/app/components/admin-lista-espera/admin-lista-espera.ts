import { Component, OnInit, signal, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  ListaEsperaService,
  ResumenEsperaFuncionAdmin,
} from '../../services/lista-espera.service';

@Component({
  selector: 'app-admin-lista-espera',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './admin-lista-espera.html',
  styleUrls: ['./admin-lista-espera.css'],
})
export class AdminListaEsperaComponent implements OnInit {
  private listaEsperaService = inject(ListaEsperaService);

  resumen = signal<ResumenEsperaFuncionAdmin[]>([]);
  cargando = signal<boolean>(true);

  async ngOnInit(): Promise<void> {
    this.cargando.set(true);
    try {
      const datos = await this.listaEsperaService.obtenerResumenAdminPorFuncion();
      this.resumen.set(datos);
    } finally {
      this.cargando.set(false);
    }
  }
}