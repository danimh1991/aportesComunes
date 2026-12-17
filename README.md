# Aportes comunes

Aplicación para registrar ingresos y calcular el reparto anual entre cuentas según reglas por fechas y persona.

## Desarrollo

1. Copia `.dev.vars.example` como `.dev.vars`. El PIN predeterminado es `0812` y puede configurarse con `APP_PIN`.
2. Ejecuta `npm install`.
3. Aplica las migraciones locales con `npx wrangler d1 migrations apply aportes-comunes-db --local`.
4. Ejecuta `npm run build` y `npx wrangler dev`.

La aplicación se publica como Cloudflare Worker con D1 en `danieta.com/aportescomunes`.

## Balance de gastos

Selecciona el año del extracto y abre **Balance** junto a **Simular**. Importa una hoja de Excel (.xls o .xlsx), un CSV o un PDF con texto. Revisa las columnas, la primera fila, el signo y los importes antes de guardar. Usa fechas día/mes/año o año-mes-día e importes en euros. El PDF se interpreta por líneas que empiezan por una fecha y terminan en importe y, opcionalmente, saldo. No hay OCR. Contrasta siempre el total con el extracto.

- Usa extractos en euros de la cuenta común. El balance compara las aportaciones calculadas para el destino elegido con los gastos brutos del periodo. No comprueba transferencias reales ni descuenta abonos o devoluciones.
- Los archivos se leen en el navegador. Al guardar, la cuenta compartida en D1 conserva los resúmenes mensuales, las reglas aprendidas y los cargos pendientes de revisión. Las reglas usan un hash del concepto normalizado. Quien tenga acceso a la aplicación puede consultar estos datos desde cualquier dispositivo.
- Los cargos clasificados se conservan hasta que cumplen tres meses desde su fecha, según el calendario de Madrid. Al vencer se borra el detalle y se mantiene el resumen. La limpieza se ejecuta por cron y al abrir Balance. Los pendientes cuentan en el gasto desde el primer día y se conservan hasta clasificarlos o excluirlos. Los movimientos ya caducados se agregan directamente al clasificarlos.
- Si coinciden meses, puedes sustituirlos completos o acumular los nuevos gastos. La detección de duplicados compara fecha, concepto normalizado e importe con los movimientos que conservan detalle. Para corregir un periodo antiguo vuelve a importar los meses completos.
- La versión local anterior permite trasladar los datos desde Balance. Comprueba los meses coincidentes antes de sustituirlos. Borrar Balance elimina los datos compartidos de todos los años y conserva los ingresos y reglas de reparto.

En **Por revisar**, abre un concepto para clasificar juntos los cargos similares. En **Movimientos recientes**, busca por concepto o subcategoría, filtra por categoría y ordena por fecha o importe. El total refleja los cargos visibles. Abre un cargo para editarlo individualmente.

**Recordar para futuras importaciones** está activado por defecto. La regla manual tiene prioridad sobre la clasificación automática. Puedes aplicar el cambio también a coincidencias ya guardadas, incluso de otros periodos mientras tengan detalle. Desmarca la opción de recordar si se trata de una excepción.

### Activación

Antes de publicar, configura un PIN privado con `npx wrangler secret put APP_PIN`. Aplica la migración `0005_balance.sql` con `npx wrangler d1 migrations apply aportes-comunes-db --remote` antes de desplegar el Worker. El despliegue registra la limpieza diaria de movimientos.

Pruebas con Node 24 mediante `node --test tests/*.test.mjs`.
