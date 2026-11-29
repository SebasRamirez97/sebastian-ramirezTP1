import { Component, OnInit, OnDestroy, inject } from '@angular/core';
import { RouterOutlet, Router } from '@angular/router';
import { CommonModule } from '@angular/common';
import { SidebarComponent } from './components/sidebar/sidebar.component';
import { supabase } from './services/supabaseClient';
import { ProximamenteService } from './services/proximamente.service';
import { ListaEsperaService } from './services/lista-espera.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [CommonModule, RouterOutlet, SidebarComponent],
  templateUrl: './app.html',
  styleUrls: ['./app.css']
})
export class AppComponent implements OnInit, OnDestroy {
  private router = inject(Router);
  private proximamenteService = inject(ProximamenteService);
  listaEsperaService = inject(ListaEsperaService);
  private authSubscription: { unsubscribe: () => void } | null = null;

  private activarServiciosUsuario(userId: string): void {
    this.proximamenteService.iniciarMonitoreoGlobal(userId);
    void this.listaEsperaService.sincronizarTurnoNotificado();
    void this.listaEsperaService.iniciarEscuchaUsuario();
  }

  private desactivarServiciosUsuario(): void {
    this.proximamenteService.detenerMonitoreoGlobal();
    this.listaEsperaService.detenerEscuchaUsuario();
    this.listaEsperaService.setTurnoNotificado(null);
    this.listaEsperaService.cerrarAvisoTurnoNotificado();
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