import { Component, OnInit, signal, inject } from '@angular/core';
import { Router } from '@angular/router';
import { AuthService } from '../../services/auth.service';
import { RolesPermisosService, RolItem } from '../../services/roles-permisos.service';
import {
  AbstractControl,
  FormGroup,
  FormControl,
  ValidationErrors,
  Validators,
  ReactiveFormsModule,
} from '@angular/forms';
import { CommonModule } from '@angular/common';

function passwordsMatchValidator(control: AbstractControl): ValidationErrors | null {
  const password = control.get('password')?.value ?? '';
  const confirmPassword = control.get('confirmPassword')?.value ?? '';

  if (!confirmPassword) {
    return null;
  }

  return password === confirmPassword ? null : { passwordMismatch: true };
}

@Component({
  selector: 'app-registrar-empleado',
  standalone: true,
  imports: [ReactiveFormsModule, CommonModule],
  templateUrl: './registrar-empleado.component.html',
  styleUrls: ['./registrar-empleado.component.css'],
})
export class RegistrarEmpleadoComponent implements OnInit {
  private authService = inject(AuthService);
  private rolesPermisosService = inject(RolesPermisosService);
  private router = inject(Router);

  formEmpleado = new FormGroup(
    {
      email: new FormControl('', [Validators.required, Validators.email]),
      password: new FormControl('', [Validators.required, Validators.minLength(6)]),
      confirmPassword: new FormControl('', [Validators.required]),
      nombre: new FormControl('', [Validators.required, Validators.minLength(2)]),
      apellido: new FormControl('', [Validators.required]),
      rol_id: new FormControl<string>('', [Validators.required]),
    },
    { validators: passwordsMatchValidator }
  );

  roles = signal<RolItem[]>([]);
  cargandoRoles = signal<boolean>(true);
  submitted = signal<boolean>(false);

  tituloModal = signal<string>('Aviso');
  mensajeModal = signal<string | null>(null);

  async ngOnInit(): Promise<void> {
    await this.cargarRoles();
  }

  async cargarRoles(): Promise<void> {
    this.cargandoRoles.set(true);
    try {
      const lista = await this.rolesPermisosService.obtenerRoles();
      this.roles.set(lista);
      if (lista.length > 0 && !this.formEmpleado.get('rol_id')?.value) {
        this.formEmpleado.patchValue({ rol_id: lista[0].id });
      }
    } catch (err: any) {
      console.error('Error al cargar roles:', err.message);
    } finally {
      this.cargandoRoles.set(false);
    }
  }

  async registrarEmpleado(): Promise<void> {
    this.submitted.set(true);
    if (this.formEmpleado.invalid) {
      this.formEmpleado.markAllAsTouched();
      return;
    }

    try {
      const { confirmPassword, ...rawData } = this.formEmpleado.getRawValue();
      const empleadoData = rawData as {
        email: string;
        password: string;
        nombre: string;
        apellido: string;
        rol_id: string;
      };

      const res: any = await this.authService.signUpEmpleado(empleadoData);

      const empleadoId = res?.id || res?.user?.id || res?.data?.user?.id || res?.data?.id || null;

      if (empleadoId && empleadoData.rol_id) {
        await this.rolesPermisosService.asignarRolAEmpleado(empleadoId, empleadoData.rol_id);
      }

      console.log('Empleado registrado exitosamente:', res);
      this.abrirModal('¡Empleado registrado y rol asignado con éxito!', 'Registro completado');

      const rolPorDefecto = this.roles()[0]?.id ?? '';
      this.formEmpleado.reset({ rol_id: rolPorDefecto });
      this.submitted.set(false);
    } catch (err: any) {
      console.error('Error al registrar empleado:', err.message);
      this.abrirModal('Error al registrar empleado: ' + err.message, 'Error');
    }
  }

  volver(): void {
    const rolPorDefecto = this.roles()[0]?.id ?? '';
    this.formEmpleado.reset({ rol_id: rolPorDefecto });
    this.submitted.set(false);
  }

  abrirModal(mensaje: string, titulo = 'Aviso'): void {
    this.tituloModal.set(titulo);
    this.mensajeModal.set(mensaje);
  }

  cerrarModal(): void {
    this.mensajeModal.set(null);
  }
}