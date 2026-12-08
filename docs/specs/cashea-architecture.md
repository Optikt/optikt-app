# Especificación de Arquitectura: Módulo Cashea y Reforma de Caja/Balance

> **Estado:** Aprobado (decisiones cerradas y verificadas contra `Control_Cashea_Optikt_Definitivo.xlsx`).
> **Alcance:** Contrato técnico transversal para los PRs 1 a 5 del dominio `cashea` y su integración con `sales`, `receivables`, `cash`, `reports` y `printing`.

---

## 1. Principios de Negocio e Invariantes Contables

### 1.1 Separación entre Deuda del Cliente en Tienda y Deuda de Cashea

- **`sale_payments` es exclusivo para cobros directos en tienda** (ventas regulares + pagos de la **inicial** de Cashea, soportando pagos mixtos en efectivo/Bs/divisas sin alterar `PaymentForm`). `sales.paid_amount_bcv_usd` se mantiene como `SUM(sale_payments.amount_bcv_usd) WHERE voided_at IS NULL`.
- **Nunca se insertan liquidaciones de lotes Cashea en `sale_payments`** (evita saldos fantasma por comisiones descontadas, mantiene limpia `/receivables`, no contamina reimpresiones de recibos y no dispara reapertura de ventas `COMPLETED` en `voidSalePayment.ts`).
- **`sales.cashea_financed_amount_usd`** (`doublePrecision NOT NULL DEFAULT 0`): columna denormalizada sincronizada en la misma transacción `db.transaction(tx)` con `cashea_orders.financed_amount_usd` (`0` en ventas no-Cashea o canceladas).
- **Saldo exigible al cliente en tienda (`saleBalance.ts`):**
  ```ts
  customerBalance = Math.max(0, sale.total - sale.paidAmountBcvUsd - sale.casheaFinancedAmountUsd);
  ```
- **Limpieza de `is_cashea_payment`:** los pagos de inicial registrados en tienda deben persistirse con `is_cashea_payment = false` (corrigiendo el auto-flag en `salePaymentSubmit.ts`).
- **Relación Venta ↔ Orden Cashea:** estrictamente `1:1` (`UNIQUE(sale_id)` en `cashea_orders`).

---

### 1.2 Ciclos Semanales y Reglas de Partición de Tramos

- **Zona horaria de negocio:** toda fecha de orden (`order_date`) se extrae en `America/Caracas` (UTC-4) desde `sales.created_at`. Una venta del domingo a las 22:30 VET (`02:30Z` del lunes UTC) pertenece al ciclo que cierra ese domingo.
- **Ciclo semanal:** Lunes (`cycle_start_date`, `ISODOW = 1`) a Domingo (`cycle_end_date = cycle_start_date + 6 días`), con fecha estimada de depósito el Martes siguiente (`expected_payout_date = cycle_start_date + 8 días`).
- **Cantidad de tramos:** `tranches_count = installments_count / 3` (`3` cuotas → 1 tramo en `+0` sem; `6` cuotas → 2 tramos en `+0` y `+6` sem / `+42` días; `9` cuotas → 3 tramos en `+0`, `+6` y `+12` sem / `+84` días).
- **Bifurcación histórica en 6 cuotas (verificada en celda `R6` de `Registro_Ordenes`):**
  - **`LEGACY_HALF` (`order_date < '2026-10-19'`):**
    - `Tramo 1 = r2(financed_amount_usd / 2)`
    - `Tramo 2 = r2(financed_amount_usd - Tramo 1)`
  - **`POST_2026_10_19` (`order_date >= '2026-10-19'`):**
    - `cuota_truncada = Math.floor((financed_amount_usd / 6) * 100 + 1e-9) / 100` _(el `+ 1e-9` evita errores IEEE-754 en centavos exactos como `26.88 / 6 = 4.48`)_
    - `Tramo 1 = r2(cuota_truncada * 3)`
    - `Tramo 2 = r2(financed_amount_usd - Tramo 1)`
- **9 cuotas:**
  - `cuota_truncada = Math.floor((financed_amount_usd / 9) * 100 + 1e-9) / 100`
  - `Tramo 1 = r2(cuota_truncada * 3)`
  - `Tramo 2 = r2(cuota_truncada * 3)`
  - `Tramo 3 = r2(financed_amount_usd - Tramo 1 - Tramo 2)`
- **Invariante:** en toda orden activa, `SUM(tranches.gross_amount_usd) === financed_amount_usd`.

---

### 1.3 Motor de Comisiones e Impuestos (Nivel Orden vs. Nivel Lote Semanal)

Verificado contra las fórmulas reales de `Proyeccion_Lotes_Semanales` (fila 19) y `Registro_Ordenes` (fila 6) de `Control_Cashea_Optikt_Definitivo.xlsx`:

1. **Snapshot inmutable por orden (`cashea_orders`):**
   - Al crear la orden se copian del plan: `snapshot_plan_name`, `snapshot_tech_service_rate_pct`, `snapshot_factoring_rate_pct`, `snapshot_iva_rate_pct` (default `16%`) y `snapshot_islr_retention_rate_pct` (default `2%`).
   - **Redondeo simétrico (`r2`):** `r2(v) = v === 0 ? 0 : (Math.sign(v) * Math.round((Math.abs(v) + Number.EPSILON) * 100)) / 100 || 0` (evita asimetrías de `Math.round` con negativos en `rounding_adjustment_usd` y `manual_adjustment_usd`, y evita `-0`).

- **Referencia estimada individual (lectura por orden/tramo):**
  - `tech_service_base_usd = r2(order_total_usd * (snapshot_tech_service_rate_pct / 100))` _(solo en Tramo 1; `0` en Tramos 2 y 3)_.
  - `tech_service_iva_usd = r2(tech_service_base_usd * (snapshot_iva_rate_pct / 100))`.
  - `tech_service_islr_retained_usd = r2(Math.max(0, tech_service_base_usd * (snapshot_islr_retention_rate_pct / 100) - 0.0001))` _(redondeo hacia abajo en medios centavos `.XX5`, réplica exacta de `ROUND(MAX(0, M*0.02 - 0.0001), 2)` del Excel)_.
  - `tech_service_total_usd = r2(tech_service_base_usd + tech_service_iva_usd - tech_service_islr_retained_usd)`.
  - `factoring_fee_usd` (estimado por tramo) = `r2(gross_amount_usd * (snapshot_factoring_rate_pct / 100))`.

2. **Cálculo autoritativo a NIVEL DE LOTE SEMANAL (Proyecciones `/cashea` y `cashea_settlements`):**
   - Para evitar desviaciones acumuladas de `$0.02–$0.05` por semana, el lote agrega y redondea una sola vez al final:
     - `gross_financed_usd = r2(SUM(tranche.gross_amount_usd))`
     - `tech_service_base_usd = r2(SUM(tranche.tech_service_base_usd))` _(de los Tramos 1 incluidos en el lote)_
     - `tech_service_iva_usd = r2(SUM(tranche.tech_service_base_usd * (tranche.snapshot_iva_rate_pct / 100)))`
     - `tech_service_islr_retained_usd = r2(Math.max(0, SUM(tranche.tech_service_base_usd * (tranche.snapshot_islr_retention_rate_pct / 100)) - 0.0001))`
     - `tech_service_total_usd = r2(tech_service_base_usd + tech_service_iva_usd - tech_service_islr_retained_usd)`
     - `factoring_total_usd = r2(SUM(tranche.gross_amount_usd * (tranche.snapshot_factoring_rate_pct / 100)))` _(`SUMPRODUCT` sin redondear por tramo individual, redondeado una vez al total del lote)_
     - `total_commissions_usd = r2(tech_service_total_usd + factoring_total_usd)`
     - `expected_net_usd = r2(gross_financed_usd - total_commissions_usd)`

3. **Conciliación bancaria, ajustes manuales y redondeo (`cashea_settlements`):**
   - `actual_received_usd` (`NOT NULL`): monto oficial recibido en USD (según Reporte Semanal Cashea / liquidación).
   - `received_amount_ves` (`NULLABLE`) y `settlement_exchange_rate` (`NULLABLE`): opcionales porque la conciliación en USD puede ocurrir antes de contar con la nota bancaria en Bs (ej. Semana 14 del Excel) y Cashea aplica su propia tasa de liquidación.
   - `manual_adjustment_usd` (`NOT NULL DEFAULT 0`) y `adjustment_notes` (`NULLABLE`): válvula de escape para reflejar notas de débito/reversos futuros descontados por Cashea sin mutar lotes históricos ya cerrados.
   - `rounding_adjustment_usd = r2(actual_received_usd - r2(expected_net_usd + manual_adjustment_usd))` (`±$0.01` típico).

---

### 1.4 Cancelaciones e Impacto en Caja / P&L (`/cash`) y Reportes

- **Cancelación de venta (`cancelSaleCore`):**
  - Si todos los tramos están `PENDING`: cancela `cashea_order` y todos sus `cashea_tranches` (`status = 'CANCELLED'`), y pone `sales.cashea_financed_amount_usd = 0`.
  - Si algún tramo ya está `SETTLED`: cancela únicamente los tramos aún `PENDING`, **jamás muta el `cashea_settlement` histórico cerrado**, y cualquier descuento posterior de Cashea se registra vía `manual_adjustment_usd` en el lote futuro donde Cashea lo aplique.
- **Imputación en Caja / P&L (`/cash`):**
  - **Flujo de Caja Real:** suma `sale_payments.amount_bcv_usd` (por `payment_date`) + `cashea_settlements.actual_received_usd` no anulados (por `paid_at`).
  - **Comisiones Cashea en P&L:** imputadas en la fecha de conciliación del lote (`cashea_settlements.paid_at`) con fórmula:
    ```ts
    casheaCommissionsNetUsd = SUM(
    	tech_service_total_usd + factoring_total_usd - rounding_adjustment_usd
    );
    ```
    _(Nota: si `manual_adjustment_usd = 0`, equivale exactamente a `gross_financed_usd - actual_received_usd`)._

---

## 2. Reglas de Backfill y Limpieza Histórica (Fase 2 / PR 5)

1. **Fuente de verdad:** `Control_Cashea_Optikt_Definitivo.xlsx` — 97 órdenes en `Registro_Ordenes` (leer `Tramo 1` y `Tramo 2` directo del Excel y hacer assert contra `LEGACY_HALF` / `POST_2026_10_19`) y 14 lotes históricos en `Auditoria_13_Semanas` (filas 5 a 18, incluyendo Semana 14 con Bs pendientes en `NULL`).
2. **Estrategia de matching:**
   - Últimas 9 órdenes (`23/11`–`28/11`) con `Orden Interna Optik-t` presente: normalizar formatos tipo `0320-1` → `order_number = 320` + validar `total`.
   - Primeras 88 órdenes (`26/08`–`19/11`) con `Orden Interna Optik-t` vacía: cruce principal por **cédula normalizada (`customers.id_number`) + ventana `±2 días` en `sales.created_at` (zona `America/Caracas`) + `sales.total`**, más archivo de overrides `cashea-manual-map.json` para ambigüedades.
3. **Doble saneamiento:**
   - **Egresos manuales de Cashea (`cash_expenses`):** verificado sobre el backup de producción del `2026-12-07` que **solo existen 3 registros en toda la tabla**, los 3 activos con descripción `"Comision de desembolso Cashea"` (`2026-09-02` `$5.81`, `2026-09-08` `$20.19`, `2026-09-15` `$77.61` — total `$103.61`). Por regla del dominio `cash` (`docs/agents/cash.md`), **nunca se hace `DELETE`**: se anulan vía soft-void (`voided_at` / `voided_by_id` / `void_reason`), ya sea manualmente con el botón **Anular** en `/cash/expenses` o automáticamente en el script del PR 5 al importar los lotes de septiembre, evitando doble contabilización.
   - **Pagos ficticios al 100% (`sale_payments`):** saneamiento de los pagos cargados al 100% en las 97 ventas Cashea del Excel (preservando únicamente la inicial real cobrada en tienda y sin revertir `sales.status` ni `completed_at`).

---

## 3. Hoja de Ruta en 5 PRs Pequeños

- **PR 1 (`cashea-pr1-foundations`):** Dominio `cashea`, migración Drizzle (`cashea_plans`, `cashea_orders`, `cashea_tranches`, `cashea_settlements` + `sales.cashea_financed_amount_usd`), motor matemático puro `casheaCalculations.ts` con unit tests contra el Excel, y CRUD administrativo de `cashea_plans` (`/cashea/plans`).
- **PR 2 (`cashea-pr2-sales-flow`):** Wizard de Nueva Venta, Conversión de Presupuesto, Edición/Cancelación de Venta, `saleBalance.ts` (+ 7 expresiones SQL de saldo en `sales`, `receivables` y `dashboard`), `/receivables`, Tickera, PDF media carta y eliminación del auto-flag `isCasheaPayment`.
- **PR 3 (`cashea-pr3-weekly-batches`):** Vista `/cashea` (Lotes Semanales proyectados y cerrados, modal «Conciliar lote», anulación de lote, resumen de cuentas por cobrar Cashea y listado de órdenes Cashea).
- **PR 4 (`cashea-pr4-cash-reports`):** Reforma de `/cash` (Flujo real + P&L con `casheaCommissionsNetUsd` + Activo Por Cobrar Cashea), Dashboard (widget admin de próximos lotes Cashea) y `/reports` (`/reports/sales` + `/reports/payments`).
- **PR 5 (`cashea-pr5-backfill`):** Scripts `--dry-run` / `--apply` de auditoría, limpieza de `cash_expenses` + `sale_payments` ficticios e importación verificada de las 97 órdenes y 14 lotes del Excel.

---

## 4. Contratos Cruzados entre PRs 2, 3 y 4

Para garantizar que los PRs 2, 3 y 4 se implementen y revisen por separado sin colisiones de archivos ni divergencias contables:

| Productor | Módulo / Símbolo                                                                                                                                                    | Consumidores                                                                       | Garantía de Contrato                                                                                                                                                                                                                                                                                                                                                 |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **PR 1**  | `src/lib/shared/casheaCalculations.ts` (`computeCasheaOrderBreakdown`, `computeCasheaBatchTotals`, `r2`)                                                            | PR 2, PR 3, PR 4, PR 5                                                             | Única fuente aritmética de tramos, ciclos Lunes–Domingo y totales de lote (`SUMPRODUCT` de factoring, IVA e ISLR agregados).                                                                                                                                                                                                                                         |
| **PR 2**  | `src/lib/shared/saleBalance.ts` (`saleBalance`, `saleHasBalance`, `saleIsPaid`, `salePaymentPercent`)                                                               | PR 2 (`sales`, `receivables`, `quotes`, `customers`, `printing`), PR 4 (`reports`) | `saleBalance = max(0, total - paidAmountBcvUsd - (casheaFinancedAmountUsd ?? 0))`. `salePaymentPercent` mide cobertura sobre la obligación del cliente en tienda (`max(0, total - casheaFinancedAmountUsd)`).                                                                                                                                                        |
| **PR 2**  | `src/lib/server/db/queries/cashea/orders.ts` (`CasheaOrderWithTranches`, `findCasheaOrderBySaleId`, `recomputeCasheaOrderSettlementStatus`)                         | PR 2 (`ordersCore`, `/sales/[id]`, recibo PDF), PR 3 (`settlementsCore`)           | `recomputeCasheaOrderSettlementStatus(orderId, now, tx)` actualiza `OPEN \| PARTIALLY_SETTLED \| SETTLED` según tramos activos y **jamás** revive una orden `CANCELLED` (`cancelledAt !== null`).                                                                                                                                                                    |
| **PR 2**  | `src/lib/server/cashea/ordersCore.ts` (`prepareCasheaOrderForCreate`, `persistCasheaOrderOnCreate`, `syncCasheaOrderOnSaleUpdate`, `cancelCasheaOrderOnSaleCancel`) | PR 2 (`createSale`, `updateSale`, `cancelSale`, `convertQuoteToSale`)              | Mantiene `sales.cashea_financed_amount_usd` sincronizado en la misma `tx`. Si `isCashea` pasa `true → false` sin tramos `SETTLED`, **elimina** la fila de `cashea_orders` (evita `23505` en `uq_cashea_orders_sale_id` si se reactiva). Bloquea cambios financieros si existe `>= 1` tramo `SETTLED`.                                                                |
| **PR 3**  | `src/lib/server/db/queries/cashea/batches.ts` (`CasheaReceivableSummary`, `getCasheaReceivableSummary`, `lockCasheaBatchCycle`)                                     | PR 3 (`/cashea`), PR 4 (`/cash` pipeline y `/dashboard` widget admin)              | `getCasheaReceivableSummary(executor?)` agrupa tramos `PENDING` por `cycle_start_date` y aplica `computeCasheaBatchTotals` por ciclo para que `/cashea`, `/cash` y `/dashboard` muestren exactamente el mismo neto esperado al centavo. `paidAt` de liquidaciones se persiste a mediodía Caracas (`YYYY-MM-DDT12:00:00-04:00`) evitando rollovers UTC de medianoche. |
| **PR 4**  | `src/lib/server/db/queries/cash/pnlMath.ts` (`computeCashPnlTotals`)                                                                                                | PR 4 (`queries/cash/report.ts`, `queries/cash/daily.ts`)                           | Unifica `grossProfit` y `netProfit = grossProfit - expenses - casheaCommissionsNetUsd + purchaseDiscountsEarned + exchangeSettlementVariance` entre resumen y tabla diaria.                                                                                                                                                                                          |
