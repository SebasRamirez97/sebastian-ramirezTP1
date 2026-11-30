import { Injectable, inject } from '@angular/core';
import { supabase } from './supabaseClient'; // Ajusta la ruta a tu cliente de Supabase
import { LogsService } from './logs.service';
import { PeliculasService } from './peliculas';
import { ListaEsperaService } from './lista-espera.service';

export interface NotificacionCancelacionFuncion {
  id: string;
  usuario_id: string;
  funcion_cancelada_id: string;
  pelicula_id: string;
  monto_acreditado: number;
  ordenes_ids: string[];
  motivo: string;
  funciones_sugeridas: any[];
  leida: boolean;
  created_at: string;
}

@Injectable({
  providedIn: 'root',
})
export class EntradasService {
  private logsService = inject(LogsService);
  private peliculasService = inject(PeliculasService);
  private listaEsperaService = inject(ListaEsperaService);

  /**
   * Genera un código aleatorio limpio de 7 letras mayúsculas
   */
  private generarCodigoRetiro(): string {
    const caracteres = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    let codigo = '';
    for (let i = 0; i < 7; i++) {
      codigo += caracteres.charAt(Math.floor(Math.random() * caracteres.length));
    }
    return codigo;
  }

  /**
   * Obtiene todas las entradas existentes para una función específica
   */
  async getEntradasPorFuncion(funcionId: string): Promise<any[]> {
    const { data, error } = await supabase
      .from('entradas')
      .select('*')
      .eq('funcion_id', funcionId)
      .neq('estado', 'disponible');

    if (error) {
      throw new Error(`Error al cargar los asientos: ${error.message}`);
    }
    return data || [];
  }

  /**
   * Bloquea un asiento inmediatamente al hacer clic (Acepta string o null para usuarioId)
   */
  async bloquearAsiento(
    funcionId: string,
    usuarioId: string | null,
    fila: string,
    numeroAsiento: number,
  ): Promise<any> {
    const { data: existente, error: errorConsulta } = await supabase
      .from('entradas')
      .select('*')
      .eq('funcion_id', funcionId)
      .eq('fila', fila)
      .eq('numero_asiento', numeroAsiento)
      .maybeSingle();

    if (errorConsulta) {
      throw new Error(`Error al verificar el asiento: ${errorConsulta.message}`);
    }

    if (existente) {
      if (existente.estado !== 'disponible') {
        throw new Error('Este asiento acaba de ser seleccionado o comprado por otro usuario.');
      }

      const { data: actualizada, error: errorUpdate } = await supabase
        .from('entradas')
        .update({
          usuario_id: usuarioId,
          estado: 'seleccionado',
          aprobada: false,
          orden_id: null,
        })
        .eq('id', existente.id)
        .eq('estado', 'disponible')
        .select();

      if (errorUpdate) {
        throw new Error(`No se pudo seleccionar el asiento: ${errorUpdate.message}`);
      }

      return actualizada && actualizada.length > 0 ? actualizada[0] : null;
    }

    const { data, error } = await supabase
      .from('entradas')
      .insert([
        {
          funcion_id: funcionId,
          usuario_id: usuarioId,
          fila: fila,
          numero_asiento: numeroAsiento,
          estado: 'seleccionado',
          aprobada: false,
        },
      ])
      .select();

    if (error) {
      if (error.code === '23505') {
        throw new Error('Este asiento acaba de ser seleccionado por otro usuario.');
      }
      throw new Error(`No se pudo seleccionar el asiento: ${error.message}`);
    }

    return data && data.length > 0 ? data[0] : null;
  }

  /**
   * Libera/Borra el asiento si el usuario lo deselecciona o cancela,
   * y notifica al primero en la lista de espera si corresponde.
   */
  async liberarAsiento(entradaId: string, funcionId?: string): Promise<void> {
    let fId = funcionId || '';

    if (!fId) {
      const { data: entradaActual } = await supabase
        .from('entradas')
        .select('funcion_id')
        .eq('id', entradaId)
        .maybeSingle();
      fId = entradaActual?.funcion_id || '';
    }

    const { error } = await supabase.from('entradas').delete().eq('id', entradaId);

    if (error) {
      throw new Error(`Error al liberar el asiento: ${error.message}`);
    }

    if (fId) {
      try {
        await this.listaEsperaService.notificarSiguienteEnFila(fId);
      } catch (err) {
        console.error('Error al notificar lista de espera tras liberar asiento:', err);
      }
    }
  }

  /**
   * Cancela una orden, libera sus asientos y notifica al siguiente en lista de espera
   */
  async cancelarOrden(
    ordenId: string,
    usuarioActual?: { id?: string | null; email?: string | null },
  ): Promise<void> {
    const { data: orden, error: errorOrden } = await supabase
      .from('ordenes')
      .select('id, codigo_retiro, estado')
      .eq('id', ordenId)
      .single();

    if (errorOrden || !orden) {
      throw new Error('No se encontró la orden a cancelar.');
    }

    const { data: entradasOrden } = await supabase
      .from('entradas')
      .select('id, funcion_id')
      .eq('orden_id', ordenId);

    const funcionesAfectadas = [
      ...new Set((entradasOrden || []).map((e: any) => e.funcion_id).filter(Boolean)),
    ];

    if (entradasOrden && entradasOrden.length > 0) {
      const idsEntradas = entradasOrden.map((e: any) => e.id);
      const { error: errorDeleteEntradas } = await supabase
        .from('entradas')
        .delete()
        .in('id', idsEntradas);

      if (errorDeleteEntradas) {
        throw new Error(`Error al liberar las entradas de la orden: ${errorDeleteEntradas.message}`);
      }
    }

    const { error: errorUpdateOrden } = await supabase
      .from('ordenes')
      .update({ estado: 'cancelado' })
      .eq('id', ordenId);

    if (errorUpdateOrden) {
      throw new Error(`Error al cancelar la orden: ${errorUpdateOrden.message}`);
    }

    for (const fId of funcionesAfectadas) {
      try {
        await this.listaEsperaService.notificarSiguienteEnFila(fId);
      } catch (err) {
        console.error(`Error al notificar lista de espera para función ${fId}:`, err);
      }
    }

    await this.logsService.registrarLog({
      accion: 'CANCELAR_ORDEN',
      entidad: 'orden',
      entidadId: orden.id,
      detalle: `Canceló orden con código ${orden.codigo_retiro} y liberó sus asientos`,
      usuarioId: usuarioActual?.id,
      usuarioEmail: usuarioActual?.email,
    });
  }

  private readonly FILAS_VIP = new Set(['R', 'S', 'T']);

  esFilaVip(fila: string): boolean {
    return this.FILAS_VIP.has((fila || '').trim().toUpperCase());
  }

  calcularPrecioGeneralPesos(funcion: any): number {
    return Number(funcion?.precio_pesos) || 0;
  }

  calcularPrecioVipPesos(funcion: any): number {
    return this.calcularPrecioGeneralPesos(funcion) * 2;
  }

  calcularPrecioGeneralPuntos(funcion: any): number {
    return Number(funcion?.precio_puntos) || 0;
  }

  calcularPrecioVipPuntos(funcion: any): number {
    return this.calcularPrecioGeneralPuntos(funcion) * 2;
  }

  obtenerPrecioAsiento(funcion: any, fila: string, metodoPago: string = 'efectivo'): number {
    const esVip = this.esFilaVip(fila);
    if (metodoPago === 'puntos') {
      return esVip
        ? this.calcularPrecioVipPuntos(funcion)
        : this.calcularPrecioGeneralPuntos(funcion);
    }
    return esVip ? this.calcularPrecioVipPesos(funcion) : this.calcularPrecioGeneralPesos(funcion);
  }

  /**
   * Confirma la compra: Calcula el total y genera la orden unificada.
   */
  async confirmarCompra(
    usuarioId: string | null,
    asientosSeleccionados: any[],
    metodoPago: string = 'efectivo',
  ): Promise<string> {
    if (asientosSeleccionados.length === 0) {
      throw new Error('No hay asientos seleccionados para comprar.');
    }

    const funcionId = asientosSeleccionados[0].funcion_id;

    const { data: funcionData, error: errorFuncion } = await supabase
      .from('funciones')
      .select('precio_pesos, precio_puntos')
      .eq('id', funcionId)
      .single();

    if (errorFuncion || !funcionData) {
      throw new Error('No se pudo obtener la información de precios de la función.');
    }

    let totalCalculado = 0;

    for (const asiento of asientosSeleccionados) {
      totalCalculado += this.obtenerPrecioAsiento(funcionData, asiento.fila, metodoPago);
    }

    const codigoUnico = this.generarCodigoRetiro();
    const idsAsientos = asientosSeleccionados.map((a) => a.id);

    const { data: orden, error: errorOrden } = await supabase
      .from('ordenes')
      .insert([
        {
          usuario_id: usuarioId,
          codigo_retiro: codigoUnico,
          estado: 'pagado',
          total: totalCalculado,
          metodo_pago: metodoPago,
        },
      ])
      .select()
      .single();

    if (errorOrden) throw new Error(`Error al generar la orden: ${errorOrden.message}`);

    const { error: errorEntradas } = await supabase
      .from('entradas')
      .update({
        estado: 'comprado',
        orden_id: orden.id,
      })
      .in('id', idsAsientos);

    if (errorEntradas) throw new Error(`Error al actualizar entradas: ${errorEntradas.message}`);

    if (funcionId) {
      try {
        await this.listaEsperaService.procesarCompraCompleta(funcionId);
      } catch (err) {
        console.error('Error al actualizar lista de espera tras compra:', err);
      }
    }

    return codigoUnico;
  }

  async confirmarCompraConCandy(
    usuarioId: string | null,
    asientos: any[] = [],
    metodoPago: string,
    itemsCandyJson: any[] = [],
    itemsConIdsFisicos: any[] = [],
    totalGeneral: number = 0,
  ): Promise<string> {
    const codigoRetiro = Math.random().toString(36).substring(2, 8).toUpperCase();

    const { data: ordenCreada, error: errorOrden } = await supabase
      .from('ordenes')
      .insert([
        {
          usuario_id: usuarioId,
          codigo_retiro: codigoRetiro,
          metodo_pago: metodoPago,
          estado: 'pagado',
          total: totalGeneral,
          items_candy: itemsCandyJson.length > 0 ? itemsCandyJson : null,
        },
      ])
      .select()
      .single();

    if (errorOrden) throw errorOrden;

    const funcionesCompra = new Set<string>();

    if (asientos && asientos.length > 0) {
      for (const a of asientos) {
        if (a?.funcion_id) funcionesCompra.add(a.funcion_id);
      }

      const idsAsientos = asientos.map((a) => a.id);
      const { error: errorAsientos } = await supabase
        .from('entradas')
        .update({ estado: 'comprado', orden_id: ordenCreada.id })
        .in('id', idsAsientos);

      if (errorAsientos) throw errorAsientos;
    }

    const idsFisicosAreservar: string[] = [];
    itemsConIdsFisicos.forEach((item) => {
      if (item.idsFisicos) {
        idsFisicosAreservar.push(...item.idsFisicos);
      }
    });

    if (idsFisicosAreservar.length > 0) {
      const { error: errorReserva } = await supabase
        .from('productos')
        .update({
          estado: 'reservado',
          orden_id: ordenCreada.id,
        })
        .in('id', idsFisicosAreservar);

      if (errorReserva) throw errorReserva;
    }

    for (const fId of funcionesCompra) {
      try {
        await this.listaEsperaService.procesarCompraCompleta(fId);
      } catch (err) {
        console.error(`Error al actualizar lista de espera tras compra en función ${fId}:`, err);
      }
    }

    return codigoRetiro;
  }

  async verificarYAprobarOrden(
    codigoRetiro: string,
    usuarioActual?: { id?: string | null; email?: string | null },
  ): Promise<any> {
    const codigoNormalizado = codigoRetiro.trim().toUpperCase();

    // 1. Buscar la orden por su código de retiro
    const { data: orden, error: errorBusqueda } = await supabase
      .from('ordenes')
      .select('id, codigo_retiro, estado, total, metodo_pago, items_candy')
      .eq('codigo_retiro', codigoNormalizado)
      .single();

    if (errorBusqueda || !orden) {
      throw new Error('No se encontró ninguna orden con el código ingresado.');
    }

    if (orden.estado === 'aprobado') {
      throw new Error('Esta orden ya fue verificada y aprobada anteriormente.');
    }

    const fechaRetiro = new Date().toISOString();

    // 2. Actualizar el estado de la orden principal a 'aprobado'
    const { data: ordenActualizada, error: errorUpdateOrden } = await supabase
      .from('ordenes')
      .update({ estado: 'aprobado' })
      .eq('id', orden.id)
      .select()
      .single();

    if (errorUpdateOrden) {
      throw new Error(`Error al aprobar la orden: ${errorUpdateOrden.message}`);
    }

    // 3. Marcar entradas como 'retirado', aprobadas y con fecha exacta de retiro
    // Solo las entradas con estado 'retirado' cuentan como película vista
    const { data: entradasActualizadas, error: errorEntradas } = await supabase
      .from('entradas')
      .update({
        estado: 'retirado',
        aprobada: true,
        retirado_en: fechaRetiro,
      })
      .eq('orden_id', orden.id)
      .select(`
        id,
        funcion_id,
        funciones (
          pelicula_id
        )
      `);

    if (errorEntradas) {
      console.error('Nota: La orden puede no contener entradas de cine.', errorEntradas.message);
    } else if (entradasActualizadas && entradasActualizadas.length > 0) {
      // Contamos cuántos asientos (entradas) corresponden a cada película en esta orden aprobada
      const conteoPorPelicula = new Map<string, number>();

      for (const entrada of entradasActualizadas as any[]) {
        const funcionRel = Array.isArray(entrada.funciones)
          ? entrada.funciones[0]
          : entrada.funciones;
        const peliculaId = funcionRel?.pelicula_id;

        if (peliculaId) {
          conteoPorPelicula.set(peliculaId, (conteoPorPelicula.get(peliculaId) || 0) + 1);
        }
      }

      for (const [peliculaId, cantidadAsientos] of conteoPorPelicula.entries()) {
        await this.peliculasService.incrementarCantidadVendida(peliculaId, cantidadAsientos);
      }
    }

    // 4. Actualizar productos físicos vinculados a 'vendido' (si estaban 'reservado' o 'comprado')
    const { error: errorProdOrden } = await supabase
      .from('productos')
      .update({ estado: 'vendido' })
      .eq('orden_id', orden.id)
      .in('estado', ['reservado', 'comprado']);

    if (errorProdOrden) {
      console.error('Error al actualizar los productos de la orden:', errorProdOrden.message);
    }

    // Respaldo por IDs en items_candy si existieran
    if (orden.items_candy && Array.isArray(orden.items_candy) && orden.items_candy.length > 0) {
      for (const item of orden.items_candy) {
        const productoId = item.id || item.producto_id;
        if (productoId) {
          await supabase
            .from('productos')
            .update({ estado: 'vendido' })
            .eq('id', productoId)
            .in('estado', ['reservado', 'comprado']);
        }
      }
    }

    // 5. Registrar en el log de actividad quién validó el QR
    await this.logsService.registrarLog({
      accion: 'VALIDAR_QR',
      entidad: 'orden',
      entidadId: orden.id,
      detalle: `Validó orden con código ${orden.codigo_retiro} (Total: $${orden.total}, Método: ${orden.metodo_pago || 'N/A'})`,
      usuarioId: usuarioActual?.id,
      usuarioEmail: usuarioActual?.email,
    });

    return ordenActualizada;
  }

  // 1. Función para extraer la edad mínima numérica del texto del límite
  async obtenerEdadMinima(limiteTexto: string): Promise<number> {
    if (!limiteTexto || limiteTexto.toUpperCase() === 'ATP') {
      return 0;
    }
    const matches = limiteTexto.match(/\d+/);
    return matches ? parseInt(matches[0], 10) : 0;
  }

  // 2. Función para calcular la edad del usuario según su fecha de nacimiento
  async calcularEdadUsuario(fechaNacimiento: string): Promise<number> {
    if (!fechaNacimiento) return 0;

    const partes = fechaNacimiento.split('T')[0].split('-');
    if (partes.length === 3) {
      const anioNac = parseInt(partes[0], 10);
      const mesNac = parseInt(partes[1], 10) - 1;
      const diaNac = parseInt(partes[2], 10);

      const hoy = new Date();
      let edad = hoy.getFullYear() - anioNac;
      const m = hoy.getMonth() - mesNac;

      if (m < 0 || (m === 0 && hoy.getDate() < diaNac)) {
        edad--;
      }
      return edad;
    }

    const hoy = new Date();
    const nacimiento = new Date(fechaNacimiento);
    let edad = hoy.getFullYear() - nacimiento.getFullYear();
    const m = hoy.getMonth() - nacimiento.getMonth();
    if (m < 0 || (m === 0 && hoy.getDate() < nacimiento.getDate())) {
      edad--;
    }
    return edad;
  }

  /**
   * Cancela una función completa de forma atómica en PostgreSQL:
   * acredita el total de las órdenes (entradas + candy, validadas o no) en `clientes.creditos`,
   * libera las butacas, registra la notificación y devuelve funciones alternativas sugeridas.
   */
  async cancelarFuncionCompleta(
    funcionId: string,
    motivo: string = 'Función suspendida por problemas técnicos',
    usuarioActual?: { id?: string | null; email?: string | null },
  ): Promise<any> {
    if (!funcionId) {
      throw new Error('Debe indicar el ID de la función a cancelar.');
    }

    const { data, error } = await supabase.rpc('cancelar_funcion_y_acreditar', {
      p_funcion_id: funcionId,
      p_motivo: motivo,
    });

    if (error) {
      throw new Error(`No se pudo cancelar la función de forma atómica: ${error.message}`);
    }

    await this.logsService.registrarLog({
      accion: 'CANCELAR_FUNCION',
      entidad: 'funcion',
      entidadId: funcionId,
      detalle: `Canceló función ${funcionId}. Total acreditado: $${data?.total_acreditado ?? 0}, butacas liberadas: ${data?.butacas_liberadas ?? 0}. Motivo: ${motivo}`,
      usuarioId: usuarioActual?.id,
      usuarioEmail: usuarioActual?.email,
    });

    return data;
  }

  /**
   * Obtiene las notificaciones de cancelación de función para un cliente
   */
  async obtenerNotificacionesCancelacion(
    usuarioId: string,
  ): Promise<NotificacionCancelacionFuncion[]> {
    if (!usuarioId) return [];

    const { data, error } = await supabase
      .from('notificaciones_cancelacion_funcion')
      .select('*')
      .eq('usuario_id', usuarioId)
      .order('created_at', { ascending: false });

    if (error) {
      throw new Error(`Error al cargar notificaciones de cancelación: ${error.message}`);
    }

    return (data || []) as NotificacionCancelacionFuncion[];
  }

  /**
   * Marca una notificación de cancelación como leída
   */
  async marcarNotificacionCancelacionLeida(notificacionId: string): Promise<void> {
    if (!notificacionId) return;

    const { error } = await supabase
      .from('notificaciones_cancelacion_funcion')
      .update({ leida: true })
      .eq('id', notificacionId);

    if (error) {
      throw new Error(`Error al marcar notificación como leída: ${error.message}`);
    }
  }
}