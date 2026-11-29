import { Component, OnInit, OnDestroy, signal, inject, computed, effect } from '@angular/core';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { CommonModule, Location } from '@angular/common';
import { toSignal } from '@angular/core/rxjs-interop';
import { Subscription } from 'rxjs';
import { FuncionesService } from '../../services/funciones';
import { PeliculasService } from '../../services/peliculas';
import { RolStaffService } from '../../services/rol-staff.service';
import { ListaEsperaService } from '../../services/lista-espera.service';
import { supabase } from '../../services/supabaseClient';
import { ListaEsperaFuncionComponent } from '../lista-espera-funcion/lista-espera-funcion';
import { Pelicula } from '../../models/pelicula.model';
import { OcultarSiStaffDirective } from '../../directives/ocultar-si-staff.directive';
import { MostrarSoloStaffDirective } from '../../directives/mostrar-solo-staff.directive';
import { formatearFechaLocal, obtenerHoyLocal } from '../../utils/fechas.util';

const ESTADOS_ASIENTO_OCUPADO = ['seleccionado', 'comprado', 'retirado'] as const;

@Component({
  selector: 'app-funciones-pelicula',
  standalone: true,
  imports: [
    RouterLink,
    CommonModule,
    ListaEsperaFuncionComponent,
    OcultarSiStaffDirective,
    MostrarSoloStaffDirective,
  ],
  templateUrl: './funciones-pelicula.html',
  styleUrls: ['./funciones-pelicula.css'],
})
export class FuncionesPeliculaComponent implements OnInit, OnDestroy {
  private route = inject(ActivatedRoute);
  private location = inject(Location);
  private funcionesService = inject(FuncionesService);
  private peliculasService = inject(PeliculasService);
  private rolStaffService = inject(RolStaffService);
  private listaEsperaService = inject(ListaEsperaService);

  private readonly CAPACIDAD_POR_DEFECTO = 518;

  private paramMapSignal = toSignal(this.route.paramMap, {
    initialValue: this.route.snapshot.paramMap,
  });

  // 🔹 Signal reactivo del ID de la película según la ruta actual
  peliculaId = computed<string>(() => this.paramMapSignal().get('id') || '');

  // 🔹 Signals de estado
  pelicula = signal<Pelicula | null>(null);
  funciones = signal<any[]>([]);
  capacidadPorSala = signal<Record<string, number>>({});
  ocupadosPorFuncion = signal<Record<string, number>>({});
  enEsperaPorFuncion = signal<Record<string, number>>({});
  cargando = signal<boolean>(true);
  rolVerificado = signal<boolean>(false);

  private subs: Subscription[] = [];

  // 🔹 Signal derivado del rol actual (se actualiza automáticamente al cambiar tipoUsuario())
  rolActual = computed<string>(() => {
    const rolRaw = this.rolStaffService.tipoUsuario();
    return typeof rolRaw === 'string' ? rolRaw.toLowerCase().trim() : '';
  });

  esStaff = computed<boolean>(() => {
    const rol = this.rolActual();
    return rol === 'admin' || rol === 'empleado';
  });

  // 🎟️ Indica si hoy estamos dentro de la ventana de preventa válida de la película
  enPreventaActiva = computed<boolean>(() => {
    const p = this.pelicula();
    if (!p?.fecha_estreno) return false;

    const hoy = obtenerHoyLocal();
    const estreno = formatearFechaLocal(p.fecha_estreno);
    if (!estreno || hoy >= estreno) return false;

    if (!p.preventa_activa) return false;

    const diasPreventa = Number(p.dias_preventa ?? 7);
    const [anio, mes, dia] = estreno.split('-').map(Number);
    const fechaInicioPreventaDate = new Date(anio, mes - 1, dia - diasPreventa);
    const inicioPreventa = formatearFechaLocal(fechaInicioPreventaDate);

    return hoy >= inicioPreventa && hoy < estreno;
  });

  // 📅 Indica si las funciones son visibles para clientes (estrenada/hoy o en preventa activa)
  funcionesHabilitadasCliente = computed<boolean>(() => {
    const p = this.pelicula();
    if (!p?.fecha_estreno) return true;

    const hoy = obtenerHoyLocal();
    const estreno = formatearFechaLocal(p.fecha_estreno);
    if (!estreno) return true;

    if (hoy >= estreno) return true;
    return this.enPreventaActiva();
  });

  // 🔹 Lista de funciones filtrada reactivamente según perfil y estado de estreno/preventa
  funcionesVisibles = computed<any[]>(() => {
    if (this.cargando()) return [];
    const lista = this.funciones();
    if (this.esStaff()) return lista;
    return this.funcionesHabilitadasCliente() ? lista : [];
  });

  constructor() {
    // Recarga automáticamente cuando cambia el ID de la película en la URL
    effect(() => {
      const id = this.peliculaId();
      if (id) {
        void this.cargarDatos(id);
      } else {
        this.pelicula.set(null);
        this.funciones.set([]);
        this.capacidadPorSala.set({});
        this.ocupadosPorFuncion.set({});
        this.enEsperaPorFuncion.set({});
        this.cargando.set(false);
      }
    });
  }

  async ngOnInit(): Promise<void> {
    await this.sincronizarRol();
  }

  ngOnDestroy(): void {
    this.limpiarSuscripciones();
  }

  private limpiarSuscripciones(): void {
    for (const s of this.subs) {
      s.unsubscribe();
    }
    this.subs = [];
  }

  private async sincronizarRol(): Promise<void> {
    try {
      await this.rolStaffService.verificarRolActual();
    } catch (error) {
      console.error('Error al verificar el rol del usuario:', error);
    } finally {
      this.rolVerificado.set(true);
    }
  }

  async cargarDatos(id: string = this.peliculaId()): Promise<void> {
    if (!id) return;

    try {
      this.cargando.set(true);
      if (!this.rolVerificado() || this.rolStaffService.tipoUsuario() === null) {
        await this.sincronizarRol();
      }

      const [peliculaData, funcionesData] = await Promise.all([
        this.peliculasService.getPeliculaPorId(id),
        this.funcionesService.getFuncionesPorPelicula(id),
      ]);

      const listaFunciones = funcionesData || [];
      this.pelicula.set(peliculaData);
      this.funciones.set(listaFunciones);

      await this.cargarOcupacionYSala(listaFunciones);
      this.suscribirRealtimeFunciones(listaFunciones);
    } catch (error) {
      console.error('Error al cargar la película y funciones:', error);
    } finally {
      this.cargando.set(false);
    }
  }

  private suscribirRealtimeFunciones(listaFunciones: any[]): void {
    this.limpiarSuscripciones();
    for (const f of listaFunciones) {
      if (!f?.id) continue;
      const sub = this.listaEsperaService.observarCambiosFuncion(f.id).subscribe(async () => {
        await this.cargarOcupacionYSala(this.funciones());
      });
      this.subs.push(sub);
    }
  }

  private async cargarOcupacionYSala(listaFunciones: any[]): Promise<void> {
    if (!listaFunciones.length) {
      this.capacidadPorSala.set({});
      this.ocupadosPorFuncion.set({});
      this.enEsperaPorFuncion.set({});
      return;
    }

    const salaIds = [...new Set(listaFunciones.map((f) => f.sala_id).filter(Boolean))];
    const funcionIds = listaFunciones.map((f) => f.id).filter(Boolean);

    const mapaSalas: Record<string, number> = {};
    if (salaIds.length > 0) {
      const { data: salasData, error: salasError } = await supabase
        .from('salas')
        .select('id, capacidad')
        .in('id', salaIds);

      if (!salasError) {
        for (const s of salasData || []) {
          mapaSalas[s.id] = Number(s.capacidad ?? this.CAPACIDAD_POR_DEFECTO);
        }
      }
    }

    for (const f of listaFunciones) {
      if (f.sala_id && !mapaSalas[f.sala_id]) {
        mapaSalas[f.sala_id] = Number(f.salas?.capacidad ?? this.CAPACIDAD_POR_DEFECTO);
      }
    }
    this.capacidadPorSala.set(mapaSalas);

    const mapaOcupados: Record<string, number> = {};
    if (funcionIds.length > 0) {
      const { data: entradasData, error: entradasError } = await supabase
        .from('entradas')
        .select('funcion_id, estado')
        .in('funcion_id', funcionIds)
        .in('estado', [...ESTADOS_ASIENTO_OCUPADO]);

      if (!entradasError) {
        for (const row of entradasData || []) {
          mapaOcupados[row.funcion_id] = (mapaOcupados[row.funcion_id] || 0) + 1;
        }
      }
    }
    this.ocupadosPorFuncion.set(mapaOcupados);

    const mapaEnEspera = await this.listaEsperaService.contarActivosEnFunciones(funcionIds);
    this.enEsperaPorFuncion.set(mapaEnEspera);
  }

  asientosDisponibles(funcion: any): number {
    const capacidad =
      (funcion?.sala_id && this.capacidadPorSala()[funcion.sala_id]) ||
      Number(funcion?.salas?.capacidad) ||
      this.CAPACIDAD_POR_DEFECTO;
    const ocupados = this.ocupadosPorFuncion()[funcion.id] || 0;
    return Math.max(0, capacidad - ocupados);
  }

  tieneListaEsperaActiva(funcion: any): boolean {
    return (this.enEsperaPorFuncion()[funcion.id] || 0) > 0;
  }

  // Agotada si no hay asientos libres O si todavía hay gente en lista de espera para esa función
  funcionEstaAgotada(funcion: any): boolean {
    return this.asientosDisponibles(funcion) <= 0 || this.tieneListaEsperaActiva(funcion);
  }

  trackByFuncion(index: number, funcion: any): string {
    return funcion.id;
  }

  volver(): void {
    this.location.back();
  }
}