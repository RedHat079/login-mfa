# Documentos legales — qué falta antes de publicarlos

Escritos para: la persona que administra la Plataforma y el abogado que los revisará (no para los usuarios finales).

Son **plantillas honestas con lo que la aplicación hace de verdad hoy**, pensadas para Panamá (Ley 81 de 2019, Decreto Ejecutivo 285 de 2021, autoridad ANTAI). **No son asesoría legal.** Antes de publicarlos, que los revise un abogado panameño.

## Datos que hay que completar
Busca `[` en ambos archivos: razón social, RUC, dirección, correos de contacto y de privacidad, dominio, fecha, proveedores (alojamiento, correo), plan y precios (sección 8 de los términos), plazos entre corchetes y jurisdicción/arbitraje.

## Cosas a preguntarle al abogado
1. ¿Qué base legal es la más sólida para que un empleador evalúe a sus empleados con simulaciones (consentimiento vs. interés legítimo del empleador), y cómo encaja con el Código de Trabajo?
2. Plazos exactos de respuesta a derechos ARCO-P y de notificación de brechas según el Decreto 285.
3. Si hace falta inscribir o notificar algo ante la ANTAI.
4. Cláusulas de transferencia internacional según dónde se aloje.
5. ITBMS y facturación cuando haya pagos.
6. Contrato de encargo (la Plataforma como custodio) entre la Plataforma y cada organización: conviene un anexo firmado o aceptado al aprobar la organización.

## Lo que la política promete y la aplicación todavía NO hace (hay que construirlo)
- **Borrado automático del registro de seguridad a los [24] meses.** Hoy no se borra nunca (a propósito solo se inserta). Hace falta una tarea de purga con un rol aparte.
- **Borrado automático de resultados de simulaciones a los [24] meses.** Hoy se borran solo al eliminar la cuenta o la organización.
- **HTTPS**: se afirma en la política; cierto solo tras desplegar.
- **Páginas públicas** `/terminos` y `/privacidad` y enlaces en el registro, con casilla de aceptación y guardado de qué versión aceptó cada persona.
- **Aviso por correo** a los usuarios cuando cambien los términos.

Si se cambia algo del tratamiento de datos (nuevos datos, nuevos proveedores), hay que actualizar la política y subir su versión.
