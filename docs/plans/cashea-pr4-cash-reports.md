---
plan name: cashea-pr4-cash-reports
plan description: Reforma de Caja y P&L (/cash), Reportes (/reports/sales y /reports/payments) y Dashboard con flujo real de liquidaciones Cashea, comisiones netas en paid_at y activo Por Cobrar Cashea
plan status: active
---

# Cashea PR 4 (Caja / P&L, Reportes y Dashboard) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Hacer que `/cash` (Caja y P&L), `/reports` (`/reports/sales` y `/reports/payments`) y `/dashboard` reflejen fielmente el flujo de caja real (`cobros en tienda + lotes Cashea conciliados`), imputen `casheaCommissionsNetUsd` en la utilidad neta en `paid_at`, y visibilicen el activo **Por Cobrar Cashea** separado de la deuda de clientes en tienda.

**Architecture:** Primero resolvemos la deuda técnica de `cash` extrayendo la fórmula duplicada de `grossProfit` / `netProfit` a `src/lib/server/db/queries/cash/pnlMath.ts` antes de restar `casheaCommissionsNetUsd = SUM(tech_service_total_usd + factoring_total_usd - rounding_adjustment_usd)`. En `/cash`, `report.ts` y `daily.ts` suman `cashea_settlements.actual_received_usd` activos (`voided_at IS NULL`) por `paid_at` (aprovechando el índice parcial `ix_cashea_settlements_active_paid_at`), mientras que `pipeline.ts` y `/dashboard` reutilizan `getCasheaReceivableSummary` (de PR 3) para garantizar paridad exacta al centavo con `/cashea`.

**Tech Stack:** SvelteKit (Svelte 5 runes), Drizzle ORM (PostgreSQL 16 + Testcontainers), Zod 4, Tailwind CSS 4, `@lucide/svelte`, LayerChart 2, Vitest.

**Spec:** `docs/specs/cashea-architecture.md` (§1.4, §3, §4)

## Global Constraints

- **No Barrels (`AGENTS.md`):** Importar siempre directo del módulo definitorio (`$lib/utils/format`, `$lib/components/branding/CasheaIsotipo.svelte`, `$lib/server/db/schema/cashea`, etc.).
- **Gate de tamaño de archivo (`scripts/check-file-size.sh`):** Mantener `src/lib/server/db/queries/cash/report.ts` `<= 300` líneas (hoy tiene `325`, bajar al extraer `pnlMath.ts` y subqueries) y `src/lib/server/db/queries/reports.ts` (`346` líneas) sin acercarse a `520` (si supera `360`, extraer `src/lib/server/db/queries/reportsCashea.ts`). Ningún archivo nuevo `> 290` líneas.
- **Invariantes sagrados de `cash` y `reports` (`docs/agents/cash.md` & `docs/agents/reports.md`):**
  - ⚠️ **NO tocar la regla de ventas `CANCELLED` en `sale_payments`:** los pagos en tienda de ventas canceladas siguen contando en caja (`report.ts` / `daily.ts`) compensados por el egreso `REFUND`; en `/reports/payments`, `grossBcvUsd` conserva su definición exacta (`pagos activos + canceladas RETAINED`, con `refundedBcvUsd` informativo) y las liquidaciones Cashea se suman en métricas explícitas (`casheaSettledUsd`, `totalRealInflowUsd = r2(grossBcvUsd + casheaSettledUsd)`).
  - ⚠️ **Consistencia Resumen vs Tabla Diaria (`/cash`):** `report.ts` y `daily.ts` deben aplicar exactamente el mismo predicado sobre `cashea_settlements` (`isNull(casheaSettlements.voidedAt)`, `gte(paidAt, from)`, `lte(paidAt, to)`) y el mismo `dayKey(sql\`date_trunc('day', ${casheaSettlements.paidAt})\`)` para que `Σ daily.collected === report.totalCollected`, `Σ daily.casheaCommissions === report.casheaCommissionsNetUsd` y `Σ daily.netProfit === report.netProfit`.
  - ⚠️ **Single parallel load en `/dashboard` (`docs/agents/dashboard.md:24`):** `getCasheaReceivableSummary()` (condicionado por `isAdminRole`) se agrega al único `Promise.all([...])` de `src/routes/(app)/dashboard/+page.server.ts`, jamás como `await` secuencial aparte.
- **Transacciones / DB:** PR 4 es 100% de lectura/agregación y UI — cero migraciones y prohibido correr `pnpm db:migrate` / `pnpm db:push`.
- **Tooltips y Rutas (`AGENTS.md`):** Usar `TriggerTooltip` / `InfoTooltip` (sin `title` nativo) y `resolve('/cashea')` de `$app/paths`.

## Cross-PR Contracts

- **Consumes from PR 1, PR 2 & PR 3:**
  - PR 1: `casheaSettlements`, `casheaTranches`, `casheaOrders` (`src/lib/server/db/schema/cashea.ts`), `r2` (`src/lib/shared/casheaCalculations.ts`).
  - PR 2: `saleBalance(sale)` (`src/lib/shared/saleBalance.ts`), `sales.casheaFinancedAmountUsd` ya restado en `dashboard.ts` (`pendingPayments`) y `/receivables`.
  - PR 3: `getCasheaReceivableSummary(executor?)` y `CasheaReceivableSummary` (`src/lib/server/db/queries/cashea/batches.ts`), y `paidAt` persistido a mediodía Caracas (`YYYY-MM-DDT12:00:00-04:00`).
- **Contrato con PR 5:** los 14 lotes históricos que inserte el backfill deben usar exactamente `paidAt = \`${paidDate}T12:00:00-04:00\`` (mismo formato que `settleCasheaBatchCore`) para que `date_trunc('day', paid_at)` en `/cash` y `/reports` los ubique en el día correcto.
- **Produces for PR 5 (Backfill Validation):**
  - Al terminar PR 5 (soft-void de los 3 egresos manuales de `$103.61` + importación de las 97 órdenes y 14 lotes del Excel), `/cash` y `/reports` reflejarán automáticamente todas las semanas históricas sin tocar una sola línea adicional de código de la aplicación.

## Review Focus

1. **Paridad exacta entre `getCashReport` y `SUM(getDailyBreakdown)` con comisiones, redondeos `±$0.01` y ajustes manuales:** Si un lote tiene `grossFinancedUsd = $100`, `techServiceTotalUsd = $5.70`, `factoringTotalUsd = $4.00`, `manualAdjustmentUsd = -$10.00` y `actualReceivedUsd = $80.29` (`expectedNet = $90.30`, `adjustedExpected = $80.30`, `roundingAdjustmentUsd = -$0.01`), entonces `casheaCommissionsNetUsd = r2(5.70 + 4.00 - (-0.01)) = $9.71` tanto en `CashReport` como en la fila diaria de `paid_at` (cubierto en Task 1).
2. **Exclusión total de `cashea_settlements` anulados (`voided_at IS NOT NULL`):** Un lote anulado no debe sumar ni un centavo a `totalCollected`, `casheaCommissionsNetUsd`, `daily` ni `/reports/payments` (cubierto en Tasks 1 y 3).
3. **Separación limpia en `getPipeline` (`/cash`) entre deuda de clientes en tienda y activo Por Cobrar Cashea:** Una venta Cashea `PENDING` de `$100` con `$40` inicial ya pagada en tienda y `$60` financiados debe aportar `$0` a deuda pendiente del cliente en tienda (`customerPendingUsd = 0`), mientras sus `$60` brutos (`$51.90` netos esperados) aparecen en `casheaReceivables` incluso después de que la venta pase a `COMPLETED` (cubierto en Task 1).
4. **Invariante de `grossBcvUsd`, reembolsos y desglose por método en `/reports/payments`:** Agregar la sección de liquidaciones Cashea BNC no debe alterar `grossBcvUsd` de cobros en tienda ni restar `refundedBcvUsd`, y las liquidaciones **no** se mezclan en `summary.byMethod` (las tarjetas «Transferencia Bs» siguen siendo solo cobros en tienda; Cashea va en su propio bloque). Hoy `getReportPayments(dateFrom, dateTo)` no recibe filtro de método; si en el futuro se agrega `paymentMethod`, debe aplicarse también con `eq(casheaSettlements.paymentMethod, paymentMethod)` sobre la consulta de liquidaciones (cubierto en Task 3).
5. **Visibilidad por rol en `/dashboard`:** El widget de próximos lotes Cashea solo debe consultarse y mostrarse para `ADMIN` y `MANAGER` (`isAdminRole`), nunca para `SELLER` ni `VIEWER` (cubierto en Task 3).

## File Map

- **Motor P&L Unificado (`pnlMath.ts`) y Queries de `/cash` (Task 1):**
  - Create: `src/lib/server/db/queries/cash/pnlMath.ts` (+ `pnlMath.spec.ts`)
  - Modify: `src/lib/server/db/queries/cash/report.ts`
  - Modify: `src/lib/server/db/queries/cash/daily.ts`
  - Modify: `src/lib/server/db/queries/cash/pipeline.ts`
  - Create: `src/lib/server/db/queries/cash/cashCashea.int.spec.ts`
- **UI y Exportación CSV de `/cash` (Task 2):**
  - Modify: `vite.config.ts` (agregar `'src/lib/components/cash/*.ts'` a `coverage.include`)
  - Modify: `src/lib/components/cash/cashReport.ts` (+ `cashReport.spec.ts`)
  - Modify: `src/lib/components/cash/CashSummary.svelte`
  - Modify: `src/lib/components/cash/CashPipeline.svelte`
  - Modify: `src/lib/components/cash/CashDailyTable.svelte`
- **Reportes (`/reports/sales`, `/reports/payments`), Dashboard (`/dashboard`) y Docs (Task 3):**
  - Modify: `src/lib/server/db/queries/reports.ts` (+ `src/lib/server/db/queries/reports.int.spec.ts`)
  - Modify: `src/routes/(app)/reports/sales/+page.svelte`
  - Modify: `src/routes/(app)/reports/payments/+page.svelte`
  - Modify: `src/lib/server/db/queries/dashboard.ts`
  - Modify: `src/lib/components/dashboard/RecentSalesTable.svelte`
  - Create: `src/lib/components/dashboard/CasheaUpcomingBatchesWidget.svelte`
  - Modify: `src/routes/(app)/dashboard/+page.server.ts` & `src/routes/(app)/dashboard/+page.svelte`
  - Modify: `docs/agents/cash.md`, `docs/agents/reports.md`, `docs/agents/dashboard.md`, `docs/agents/cashea.md`

---

### Task 1: Extracción de `pnlMath.ts` e Integración Cashea en Queries de `/cash` (`report`, `daily`, `pipeline`)

**Files:**
- Create: `src/lib/server/db/queries/cash/pnlMath.ts`
- Test: `src/lib/server/db/queries/cash/pnlMath.spec.ts`
- Modify: `src/lib/server/db/queries/cash/report.ts`
- Modify: `src/lib/server/db/queries/cash/daily.ts`
- Modify: `src/lib/server/db/queries/cash/pipeline.ts`
- Create: `src/lib/server/db/queries/cash/cashCashea.int.spec.ts`

**Interfaces:**
- Consumes: `casheaSettlements` (`src/lib/server/db/schema/cashea.ts`), `getCasheaReceivableSummary` & `CasheaReceivableSummary` (`src/lib/server/db/queries/cashea/batches.ts`), `r2` (`src/lib/shared/casheaCalculations.ts`), `SaleStatus` (`src/lib/shared/enums`).
- Produces:
  - `src/lib/server/db/queries/cash/pnlMath.ts`:
    ```ts
    export interface CashPnlInputs {
    	grossRevenue: number;
    	otherIncome: number;
    	cogs: number;
    	expenses: number;
    	casheaCommissionsNetUsd: number;
    	purchaseDiscountsEarned: number;
    	exchangeSettlementVariance: number;
    }
    export interface CashPnlTotals {
    	totalIncome: number;
    	grossProfit: number;
    	grossMarginPct: number;
    	netProfit: number;
    }
    export function computeCashPnlTotals(input: CashPnlInputs): CashPnlTotals;
    export function computeSettlementNetCommissionUsd(row: {
    	techServiceTotalUsd: number;
    	factoringTotalUsd: number;
    	roundingAdjustmentUsd: number;
    }): number; // r2(techServiceTotalUsd + factoringTotalUsd - roundingAdjustmentUsd)
    ```
  - `CashReport` (`report.ts`): extiende con `storeCollectedUsd: number`, `storePaymentsCount: number`, `casheaSettledCollectedUsd: number`, `casheaSettlementsCount: number`, `casheaGrossSettledUsd: number`, `casheaCommissionsNetUsd: number` (donde `totalCollected = r2(storeCollectedUsd + casheaSettledCollectedUsd)` y `paymentsCount = storePaymentsCount + casheaSettlementsCount`).
  - `DailyBreakdownRow` (`daily.ts`): extiende con `storeCollected: number`, `casheaCollected: number`, `casheaCommissions: number` (donde `collected = r2(storeCollected + casheaCollected)`).
  - `PipelineSnapshot` (`pipeline.ts`): corrige `totalPending = Math.max(0, billed - collected - casheaFinanced)` sobre ventas por entregar (`inArray(sales.status, [SaleStatus.PENDING, SaleStatus.IN_PROGRESS, SaleStatus.READY])` tipado sin SQL crudo, resolviendo deuda técnica `cash.md:60,63` en una sola query de ítems con `FILTER`) y agrega `casheaFinancedOnOpenSales: number` + `casheaReceivables: CasheaReceivableSummary`.

- [ ] **Step 1: Escribir tests unitarios fallidos en `pnlMath.spec.ts`**

Probar `computeCashPnlTotals` y `computeSettlementNetCommissionUsd`:
- Sin Cashea (`casheaCommissionsNetUsd: 0`) reproduce al centavo la fórmula actual `grossProfit - expenses + purchaseDiscountsEarned + exchangeSettlementVariance`.
- Con lote Cashea (`techServiceTotalUsd: 5.7, factoringTotalUsd: 4.0, roundingAdjustmentUsd: -0.01`) → `casheaCommissionsNetUsd = 9.71`, y `roundingAdjustmentUsd: +0.01` → `casheaCommissionsNetUsd = 9.69`.
- `grossMarginPct = 0` cuando `totalIncome === 0`.

- [ ] **Step 2: Correr `pnlMath.spec.ts` para verificar fallo**

Run: `pnpm vitest run --project=server src/lib/server/db/queries/cash/pnlMath.spec.ts`
Expected: FAIL.

- [ ] **Step 3: Implementar `pnlMath.ts`, actualizar `report.ts`, `daily.ts`, `pipeline.ts` y crear `cashCashea.int.spec.ts`**

1. Implementar `src/lib/server/db/queries/cash/pnlMath.ts` (`<= 60` líneas).
2. Actualizar `src/lib/server/db/queries/cash/report.ts` (**mantener `<= 300` líneas**) y `daily.ts` (`<= 245` líneas) agregando la query paralela sobre `casheaSettlements` (`WHERE voided_at IS NULL AND paid_at BETWEEN from AND to`) y delegando `grossProfit`/`netProfit` en `computeCashPnlTotals`.
3. Actualizar `src/lib/server/db/queries/cash/pipeline.ts` (`<= 115` líneas) usando `inArray(sales.status, [SaleStatus.PENDING, SaleStatus.IN_PROGRESS, SaleStatus.READY])`, restando `casheaFinancedAmountUsd` de `totalPending` e incluyendo `getCasheaReceivableSummary(executor)` en el `Promise.all`.
4. Crear `src/lib/server/db/queries/cash/cashCashea.int.spec.ts` validando paridad `SUM(daily) === report`, exclusión de lotes anulados y separación de `pipeline`.

- [ ] **Step 4: Verificar tests unitarios, tipos y tamaño de archivos**

Run: `pnpm vitest run --project=server src/lib/server/db/queries/cash/pnlMath.spec.ts src/lib/server/db/queries/cash.spec.ts && pnpm check && bash scripts/check-file-size.sh`
Expected: PASS (`report.ts <= 300` líneas).

- [ ] **Step 5: Commit**

```bash
git add src/lib/server/db/queries/cash/pnlMath.ts src/lib/server/db/queries/cash/pnlMath.spec.ts src/lib/server/db/queries/cash/report.ts src/lib/server/db/queries/cash/daily.ts src/lib/server/db/queries/cash/pipeline.ts src/lib/server/db/queries/cash/cashCashea.int.spec.ts
git commit -m "feat(cash): unify P&L math and integrate Cashea settlements and receivable pipeline"
```

---

### Task 2: UI de `/cash` (`CashSummary`, `CashPipeline`, `CashDailyTable`) y Exportación CSV

**Files:**
- Modify: `vite.config.ts`
- Modify: `src/lib/components/cash/cashReport.ts`
- Test: `src/lib/components/cash/cashReport.spec.ts`
- Modify: `src/lib/components/cash/CashSummary.svelte`
- Modify: `src/lib/components/cash/CashPipeline.svelte`
- Modify: `src/lib/components/cash/CashDailyTable.svelte`

**Interfaces:**
- Consumes: `CashReport`, `DailyBreakdownRow`, `PipelineSnapshot` (`Task 1`).
- Produces:
  - `CASH_CSV_HEADERS` (`12` columnas, agregando `'Comisiones Cashea'` antes de `'Utilidad Neta'`) y `buildCashCsvRows(daily)` actualizado.
  - `CashSummary.svelte`: desglose en `Cobrado` (`Tienda $X · Cashea $Y`), tarjeta/indicador `Comisiones Cashea` (`-USD X,XX` en `paid_at`) y leyenda actualizada de `Utilidad Neta` (`"Bruta - egresos - com. Cashea + desc."`).
  - `CashPipeline.svelte`: bloque **Activo Por Cobrar Cashea** junto a `Ventas por entregar` mostrando tramos/órdenes pendientes, Bruto pendiente, Neto esperado y fecha del próximo corte con enlace `resolve('/cashea')`.
  - `CashDailyTable.svelte`: columna `Com. Cashea` + tooltip en `Cobrado` cuando `casheaCollected > 0` + corrección del `<td colspan="12">` en estado vacío.

- [ ] **Step 1: Actualizar tests en `cashReport.spec.ts` para las 12 columnas CSV con `casheaCommissions`**

Verificar `CASH_CSV_HEADERS.length === 12` y posición exacta de `'Comisiones Cashea'` y `row.casheaCommissions.toFixed(2)`.

- [ ] **Step 2: Correr `cashReport.spec.ts` para verificar fallo**

Run: `pnpm vitest run --project=server src/lib/components/cash/cashReport.spec.ts`
Expected: FAIL (`expected 11 to be 12`).

- [ ] **Step 3: Implementar los cambios en `cashReport.ts`, `vite.config.ts`, `CashSummary.svelte`, `CashPipeline.svelte` y `CashDailyTable.svelte`**

Agregar `'src/lib/components/cash/*.ts'` a `test.coverage.include` en `vite.config.ts`, actualizar `cashReport.ts` y los 3 componentes manteniendo cada `.svelte` `<= 295` líneas y sin `title` nativos.

- [ ] **Step 4: Verificar tests, lint, `pnpm check` y tamaño de archivos**

Run: `pnpm vitest run --project=server src/lib/components/cash/cashReport.spec.ts && pnpm check && bash scripts/check-file-size.sh`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add vite.config.ts src/lib/components/cash/cashReport.ts src/lib/components/cash/cashReport.spec.ts src/lib/components/cash/CashSummary.svelte src/lib/components/cash/CashPipeline.svelte src/lib/components/cash/CashDailyTable.svelte
git commit -m "feat(cash): display Cashea inflow, net commissions, receivable asset, and CSV column"
```

---

### Task 3: Reportes (`/reports/sales`, `/reports/payments`), Widget Admin en `/dashboard` y Docs de Dominio

**Files:**
- Modify: `src/lib/server/db/queries/reports.ts`
- Test: `src/lib/server/db/queries/reports.int.spec.ts`
- Modify: `src/routes/(app)/reports/sales/+page.svelte`
- Modify: `src/routes/(app)/reports/payments/+page.svelte`
- Modify: `src/lib/server/db/queries/dashboard.ts`
- Modify: `src/lib/components/dashboard/RecentSalesTable.svelte`
- Create: `src/lib/components/dashboard/CasheaUpcomingBatchesWidget.svelte`
- Modify: `src/routes/(app)/dashboard/+page.server.ts`
- Modify: `src/routes/(app)/dashboard/+page.svelte`
- Modify: `docs/agents/cash.md`
- Modify: `docs/agents/reports.md`
- Modify: `docs/agents/dashboard.md`
- Modify: `docs/agents/cashea.md`

**Interfaces:**
- Consumes: `saleBalance` (`PR 2`), `getCasheaReceivableSummary` & `CasheaReceivableSummary` (`PR 3`), `casheaSettlements` (`PR 1`), `isAdminRole` (`$lib/shared/enums/roles`).
- Produces:
  - `ReportSale` (`queries/reports.ts`): agrega `isCashea: boolean`, `casheaFinancedAmountUsd: number`, `balanceUsd: number` (`saleBalance(sale)`).
  - `SalesReportSummary` (`queries/reports.ts`): agrega `casheaCount: number`, `totalCasheaFinanced: number`, `totalCustomerPending: number`.
  - `CasheaSettlementReportRow` & `PaymentsReportResult` (`queries/reports.ts`): mantiene intactos `payments`, `refunds` y `summary.grossBcvUsd`, y agrega `casheaSettlements: CasheaSettlementReportRow[]` + `summary.casheaSettledUsd`, `summary.casheaCommissionsNetUsd`, `summary.totalRealInflowUsd`.
  - `RecentSale` (`queries/dashboard.ts`): agrega `isCashea: boolean`.
  - `CasheaUpcomingBatchesWidget.svelte`: widget admin/manager en `/dashboard` alimentado por `casheaSummary: CasheaReceivableSummary | null`.

- [ ] **Step 1: Extender `reports.int.spec.ts` con casos Cashea para `getReportSales` y `getReportPayments`**

Probar sobre BD real:
- `getReportSales` expone `isCashea`, `casheaFinancedAmountUsd`, `balanceUsd` (`$0` cuando la inicial ya se cobró) y suma `totalCasheaFinanced` en `summary`.
- `getReportPayments` no incluye liquidaciones Cashea dentro de `summary.byMethod` (un lote `TRANSFERENCIA_BS` de `$500` no infla la tarjeta «Transferencia Bs»).
- `getReportPayments` mantiene `grossBcvUsd` intacto para cobros en tienda, incluye lotes Cashea activos por `paid_at` en `casheaSettlements` / `casheaSettledUsd` / `casheaCommissionsNetUsd` / `totalRealInflowUsd`, e ignora lotes con `voided_at IS NOT NULL`.

- [ ] **Step 2: Implementar queries y vistas en `/reports/sales`, `/reports/payments` y `/dashboard`**

1. Actualizar `src/lib/server/db/queries/reports.ts` (manteniendo `<= 430` líneas).
2. En `src/routes/(app)/reports/sales/+page.svelte` (`<= 270` líneas): mostrar KPI `Financiado Cashea`, badge Cashea + columnas `Financiado Cashea` y `Saldo Cliente` en tabla y CSV.
3. En `src/routes/(app)/reports/payments/+page.svelte` (`<= 295` líneas): mostrar KPIs `Cobros Tienda`, `Liquidado Cashea (BNC)` y `Flujo Real Total`, más tabla de `Liquidaciones Cashea` del período y columnas claras en CSV.
4. En `src/lib/server/db/queries/dashboard.ts` y `RecentSalesTable.svelte`: exponer `isCashea` y mostrar badge compacto `CasheaIsotipo`.
5. Crear `src/lib/components/dashboard/CasheaUpcomingBatchesWidget.svelte` (`<= 140` líneas) y cargarlo en el `Promise.all` único de `src/routes/(app)/dashboard/+page.server.ts` cuando `isAdminRole(locals.user?.role)` sea `true` (`Promise.resolve(null)` en otro caso), montándolo en la columna derecha de `src/routes/(app)/dashboard/+page.svelte`.
6. Sincronizar `docs/agents/{cash,reports,dashboard,cashea}.md` (marcando como resuelta en `cash.md` la deuda técnica de `netProfit` duplicado y filtros SQL crudos en `pipeline.ts`).

- [ ] **Step 3: Ejecutar todos los gates de verificación de PR 4**

Run: `pnpm lint && pnpm check && pnpm test:unit && bash scripts/check-file-size.sh && pnpm agents:coverage && pnpm agents:docs && node scripts/check-agents-docs.mjs origin/main`
Expected: PASS (`0 errors`, `0 warnings`, todos los archivos `<= 520` líneas).

- [ ] **Step 4: Commit**

```bash
git add src/lib/server/db/queries/reports.ts src/lib/server/db/queries/reports.int.spec.ts src/routes/\(app\)/reports/sales/+page.svelte src/routes/\(app\)/reports/payments/+page.svelte src/lib/server/db/queries/dashboard.ts src/lib/components/dashboard/RecentSalesTable.svelte src/lib/components/dashboard/CasheaUpcomingBatchesWidget.svelte src/routes/\(app\)/dashboard/+page.server.ts src/routes/\(app\)/dashboard/+page.svelte docs/agents/
git commit -m "feat(reports,dashboard): add Cashea analytics, settlement inflows, and upcoming batches widget"
```
