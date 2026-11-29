import { Component, Input, inject, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ListaEsperaService } from '../../services/lista-espera.service';

@Component({
  selector: 'app-timer-lista-espera',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './timer-lista-espera.html',
  styleUrls: ['./timer-lista-espera.css'],
})
export class TimerListaEsperaComponent {
  @Input({ required: true }) funcionId!: string;

  listaEsperaService = inject(ListaEsperaService);

  visibleParaEstaFuncion = computed<boolean>(() => {
    const turno = this.listaEsperaService.turnoNotificado();
    return !!this.funcionId && !!turno && turno.estado === 'notificado' && turno.funcion_id === this.funcionId;
  });
}