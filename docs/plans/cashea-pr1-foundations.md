---
plan name: cashea-pr1-foundations
plan description: Fundaciones del dominio Cashea, esquema/migración Drizzle, motor matemático puro verificado con Excel y CRUD de planes Cashea
plan status: active
---

# Cashea PR 1 (Fundaciones y Catálogo de Planes) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Crear el dominio `cashea` con su motor matemático puro verificado al centavo contra el Excel de control, el esquema y migración Drizzle completa (`cashea_plans`, `cashea_orders`, `cashea_tranches`, `cashea_settlements` + `sales.cashea_financed_amount_usd`), y el CRUD administrativo completo de planes Cashea (`/cashea/plans`).

**Architecture:** Siguiendo las fronteras de capas de Optikt (`UI → remote → server/*Core (DT9) → db/queries → Drizzle`), aislamos toda la aritmética financiera y de ciclos semanales en `src/lib/shared/casheaCalculations.ts` (consumible por cliente y servidor), definimos el modelo relacional completo del módulo en una única migración aditiva `0056_cashea-foundations.sql` con seed inicial idempotente de planes, e implementamos la gestión de planes con actualizaciones parciales DT26 y auditoría fuera de transacción.

**Tech Stack:** SvelteKit (Svelte 5 runes), Drizzle ORM (PostgreSQL 16 + Testcontainers), Zod 4, Tailwind CSS 4, `@lucide/svelte`, Vitest.

**Spec:** `docs/specs/cashea-architecture.md`

## Global Constraints

- **No Barrels (`AGENTS.md`):** Nunca crear `index.ts` nuevos ni importar desde rutas barrel en código nuevo (importar directo del archivo definitorio, p. ej. `$lib/components/ui/Button.svelte`, `$lib/server/db/schema/cashea`). Única excepción existente: registrar `export * from './cashea'` en `src/lib/server/db/schema/index.ts`.
- **Gate de tamaño de archivo (`scripts/check-file-size.sh`):** Ningún archivo `.ts`/`.svelte` de producción debe superar `300` líneas (warn) ni `520` (fail).
- **Zona horaria de negocio:** Extraer el día calendario de la orden (`YYYY-MM-DD`) siempre en `America/Caracas` (UTC-4), nunca con `.slice(0, 10)` sobre timestamps UTC ni importando `date-fns` fuera de `src/lib/dates.ts`.
- **Reglas exactas de redondeo Excel (`docs/specs/cashea-architecture.md` §1.2–§1.3):** `r2(v)` simétrico para negativos (`(Math.sign(v) * Math.round((Math.abs(v) + Number.EPSILON) * 100)) / 100 || 0`); ISLR = `r2(Math.max(0, base * (islrPct / 100) - 0.0001))`; truncamiento de cuota `>= 2026-10-19` = `Math.floor((financed / installments) * 100 + 1e-9) / 100`; proyecciones y liquidaciones de lote calculan IVA, ISLR y Factoring (`SUMPRODUCT`) sobre el agregado del lote semanal.
- **Transacciones, DT26 y Auditoría:** Toda escritura relacionada usa `db.transaction(tx)` pasando `executor: DbOrTx = db`; updates parciales usan `partialUpdate(Create*Schema)` + `buildChangedFields`; `auditService.log*` va siempre **después** del commit de la transacción; **NO ejecutar `pnpm db:migrate` ni `pnpm db:push` contra bases remotas** (validar migración exclusivamente vía Testcontainers con `pnpm test:integration`).
- **Tooltips (`AGENTS.md`):** Prohibido `title` nativo y prohibido `disabled` nativo dentro de `TriggerTooltip` (usar `{#snippet trigger({ props })}` + `{...props}` + `aria-disabled` + guard en handler).
- **Documentación de dominio (`scripts/agents-domains.json`):** Registrar el dominio `cashea`, crear `docs/agents/cashea.md` y sincronizar `docs/agents/sales.md` y `docs/agents/history.md`.

## Review Focus

1. **Rollover UTC en ventas del domingo por la noche (`2026-11-30T02:30:00.000Z` = Domingo `2026-11-29` 22:30 VET):** Debe caer en el ciclo `2026-11-23..2026-11-29` (pago martes `2026-12-01`), nunca saltar al lunes `2026-11-30` (cubierto en Task 1).
2. **Trampa binaria IEEE-754 al dividir entre 6 (`$26.88 / 6 = 4.48`, donde `(26.88 / 6) * 100 === 447.99999999999994`):** `ROUNDDOWN` debe dar `$4.48 × 3 = $13.44` y jamás `$4.47 × 3 = $13.41` (cubierto en Task 1).
3. **Frontera de medio centavo en retención ISLR (`$55.00` total al `5%` → `base = $2.75`, `2.75 × 2% = $0.055`):** Debe redondear hacia abajo a `$0.05` (no `$0.06`), y con `base = $0` debe dar `0` exacto sin negativos (cubierto en Task 1).
4. **Unicidad atómica del plan predeterminado y bloqueo al desactivarlo:** Promover un plan a `isDefault = true` debe limpiar el anterior en la misma `tx` sin violar el índice parcial único; intentar desactivar (`isActive = false`) el plan actualmente `isDefault = true` o crear un plan `isDefault = true` con `isActive = false` debe rechazarse limpiamente (cubierto en Task 3).
5. **Preservación de `0` vs `null` vs `undefined` en `defaultInitialPct` (DT26):** Editar solo el `name` del plan `NIVEL_6` (`defaultInitialPct = 0`) no debe convertir `0` en `null` ni resetear `allowedInstallments` (cubierto en Task 3).

---

## File Structure

- **Dominio y Docs:**
  - Modify: `scripts/agents-domains.json` — agregar dominio `cashea` antes de `shared`.
  - Create: `docs/agents/cashea.md` — reglas de dominio, invariantes contables y testing.
  - Modify: `docs/agents/sales.md`, `docs/agents/history.md` — documentar `cashea_financed_amount_usd` y nuevos `EntityType`.
- **Lógica Pura Compartida y Enums:**
  - Create: `src/lib/shared/enums/casheaTypes.ts` — estados de orden/tramo, reglas de truncamiento, cuotas permitidas (`3 | 6 | 9`), labels y variantes de badge.
  - Modify: `src/lib/dates.ts` (+ `src/lib/dates.spec.ts`) — helper `toCaracasISODate(isoOrDate: string): string` y `addISODays(isoDate: string, days: number): string` (centralizando `date-fns` en `src/lib/dates.ts`).
  - Create: `src/lib/shared/casheaCalculations.ts` (+ `src/lib/shared/casheaCalculations.spec.ts`) — cálculo de ciclo Lunes–Domingo, desglose por orden/tramos y cálculo agregado de lote semanal (`SUMPRODUCT`).
- **Esquema DB, Historial y Migración:**
  - Create: `src/lib/server/db/schema/cashea.ts` — tablas `casheaPlans`, `casheaOrders`, `casheaTranches`, `casheaSettlements` + enums + sequence.
  - Modify: `src/lib/server/db/schema/sales.ts` — columna `casheaFinancedAmountUsd`.
  - Modify: `src/lib/server/db/schema/index.ts` — `export * from './cashea'`.
  - Modify: `src/lib/server/db/schema/changeHistory.ts` & `src/lib/components/history/display-utils.ts` (+ `display-utils.spec.ts`) — registrar `'cashea_plan'`, `'cashea_order'`, `'cashea_settlement'`.
  - Create: `drizzle/0056_cashea-foundations.sql` (+ metadata Drizzle vía `pnpm db:generate`) — DDL completo + seed idempotente de los 5 planes iniciales.
- **Schemas, Queries, Core y Remotes de Planes:**
  - Create: `src/lib/schemas/cashea.ts` (+ `src/lib/schemas/cashea.spec.ts`) — validación Zod de planes Cashea con `partialUpdate`.
  - Create: `src/lib/server/db/queries/cashea/plans.ts` — queries puras con `executor: DbOrTx = db` + `seedDefaultCasheaPlans`.
  - Create: `src/lib/server/cashea/plansCore.ts` (+ `src/lib/server/cashea/plansCore.int.spec.ts`) — casos de uso transaccionales y auditoría post-tx.
  - Create: `src/lib/remote/cashea/plans.remote.ts` — endpoints `query` y `command`.
- **UI y Rutas (`/cashea` y `/cashea/plans`):**
  - Modify: `src/lib/shared/routes.ts` & `src/lib/components/layout/Sidebar.svelte` — acceso `Cashea` en sección Admin/Manager.
  - Create: `src/routes/(app)/cashea/+page.server.ts` — guard + redirect temporal a `/cashea/plans` (en PR 3 pasará a Lotes Semanales).
  - Create: `src/routes/(app)/cashea/plans/+page.server.ts` & `src/routes/(app)/cashea/plans/+page.svelte` — página SSR + filtros reactivos.
  - Create: `src/lib/components/cashea/plans/CasheaPlansTable.svelte` — tabla/tarjetas de planes con acciones y visor de auditoría.
  - Create: `src/lib/components/cashea/plans/CasheaPlanFormModal.svelte` — modal crear/editar plan con simulador en vivo sobre orden de `$100`.

---

### Task 1: Dominio `cashea`, Helpers de Fecha Caracas y Motor Matemático (`casheaCalculations.ts`)

**Files:**
- Modify: `scripts/agents-domains.json`
- Create: `docs/agents/cashea.md`
- Modify: `src/lib/dates.ts`
- Modify: `src/lib/dates.spec.ts`
- Create: `src/lib/shared/enums/casheaTypes.ts`
- Create: `src/lib/shared/casheaCalculations.ts`
- Test: `src/lib/shared/casheaCalculations.spec.ts`

**Interfaces:**
- Consumes: `r2(value: number): number` pattern (`Math.round((value + Number.EPSILON) * 100) / 100`).
- Produces:
  - `src/lib/dates.ts`:
    - `toCaracasISODate(isoOrDate: string): string` (`'YYYY-MM-DD'` en `America/Caracas`; si recibe `'YYYY-MM-DD'` exacto lo devuelve tal cual).
    - `addISODays(isoDate: string, days: number): string` (`'YYYY-MM-DD'`), `isoWeekday(isoDate: string): number` (`1 = Lunes .. 7 = Domingo`).
  - `src/lib/shared/enums/casheaTypes.ts`:
    - `CasheaOrderStatus` (`OPEN | PARTIALLY_SETTLED | SETTLED | CANCELLED`), `CasheaTrancheStatus` (`PENDING | SETTLED | CANCELLED`), `CasheaTruncationRule` (`LEGACY_HALF | POST_2026_10_19`), `CASHEA_TRUNCATION_CUTOFF_DATE = '2026-10-19'`, `ALLOWED_CASHEA_INSTALLMENTS = [3, 6, 9] as const`, `type CasheaInstallmentCount = 3 | 6 | 9`.
  - `src/lib/shared/casheaCalculations.ts`:
    - `resolveCasheaTruncationRule(orderDateIso: string): CasheaTruncationRule`
    - `computeCasheaCycleDates(orderDateOrTimestamp: string, cycleOffsetWeeks?: number): { orderDate: string; cycleStartDate: string; cycleEndDate: string; expectedPayoutDate: string }`
    - `computeCasheaIslrUsd(techServiceBaseUsd: number, islrRetentionRatePct: number): number`
    - `computeCasheaOrderBreakdown(input: CasheaOrderCalcInput): CasheaOrderCalcResult`
    - `computeCasheaBatchTotals(tranches: readonly CasheaBatchTrancheInput[], opts?: { manualAdjustmentUsd?: number; actualReceivedUsd?: number }): CasheaBatchCalcResult`

- [x] **Step 1: Registrar el dominio `cashea` en `scripts/agents-domains.json` y crear `docs/agents/cashea.md`**

Agregar la entrada `"id": "cashea"` antes de `"shared"` en `scripts/agents-domains.json` con globs:
`"src/lib/components/cashea/**"`, `"src/routes/(app)/cashea/**"`, `"src/lib/remote/cashea/**"`, `"src/lib/server/cashea/**"`, `"src/lib/server/db/queries/cashea/**"`, `"src/lib/schemas/cashea*"`, `"src/lib/server/db/schema/cashea.ts"`, `"src/lib/shared/cashea*"`, `"src/lib/shared/enums/casheaTypes.ts"`.
Crear `docs/agents/cashea.md` siguiendo `docs/agents/_TEMPLATE.md` con las invariantes de `docs/specs/cashea-architecture.md`.

- [x] **Step 2: Escribir los tests fallidos de fechas Caracas y `casheaCalculations.spec.ts`**

En `src/lib/shared/casheaCalculations.spec.ts`, cubrir con valores exactos del Excel:
```ts
// 1) Fila 6 real de Registro_Ordenes (2026-08-26 < 2026-10-19 -> LEGACY_HALF, 6 cuotas, 4% + 2.4%, Total $105, Inicial $20)
expect(row6).toMatchObject({
	orderDate: '2026-08-26',
	truncationRule: 'LEGACY_HALF',
	financedAmountUsd: 85,
	techServiceBaseUsd: 4.2,
	techServiceIvaUsd: 0.67,
	techServiceIslrRetainedUsd: 0.08,
	techServiceTotalUsd: 4.79,
	totalFactoringFeeUsd: 2.04,
	totalExpectedNetUsd: 78.17
});
expect(row6.tranches).toEqual([
	expect.objectContaining({
		trancheNumber: 1,
		cycleOffsetWeeks: 0,
		cycleStartDate: '2026-08-24',
		cycleEndDate: '2026-08-30',
		expectedPayoutDate: '2026-09-01',
		grossAmountUsd: 42.5,
		techServiceTotalUsd: 4.79,
		factoringFeeUsd: 1.02,
		expectedNetUsd: 36.69
	}),
	expect.objectContaining({
		trancheNumber: 2,
		cycleOffsetWeeks: 6,
		cycleStartDate: '2026-10-05',
		cycleEndDate: '2026-10-11',
		expectedPayoutDate: '2026-10-13',
		grossAmountUsd: 42.5,
		techServiceTotalUsd: 0,
		factoringFeeUsd: 1.02,
		expectedNetUsd: 41.48
	})
]);

// 2) Misma orden desde 2026-10-19 -> POST_2026_10_19: 85/6 = 14.1666 -> 14.16 * 3 = 42.48 y 42.52
// 3) Trampa IEEE-754: financed = 26.88 en 6 cuotas post-19/10 -> Tramo 1 = 13.44, Tramo 2 = 13.44 (NO 13.41 / 13.47)
// 4) Frontera medio centavo ISLR: orderTotal = 55 @ 5% -> base = 2.75, islr = 0.05 (NO 0.06); orderTotal = 0 -> islr = 0
// 5) 9 cuotas ($100 financiado -> 33.33, 33.33, 33.34 en offsets 0, 6, 12 semanas) y Nivel 6 ($0 inicial)
// 6) Domingo 22:30 VET ('2026-11-30T02:30:00.000Z') -> orderDate '2026-11-29', cycleStartDate '2026-11-23', expectedPayoutDate '2026-12-01'
// 7) Lote semanal SUMPRODUCT: 2 tramos de $33.35 @ 4% factoring -> factoringTotalUsd = 2.67 (vs 1.33+1.33=2.66 individual), más ajuste manual (-10) y redondeo (-0.01)
```

- [x] **Step 3: Ejecutar Vitest para verificar que el spec falla**

Run: `pnpm vitest run src/lib/dates.spec.ts src/lib/shared/casheaCalculations.spec.ts`
Expected: FAIL (`Cannot find module './casheaCalculations'`).

- [x] **Step 4: Implementar `toCaracasISODate` / `addISODays` en `src/lib/dates.ts`, `casheaTypes.ts` y `casheaCalculations.ts`**

En `src/lib/dates.ts`, si el input coincide con `/^\d{4}-\d{2}-\d{2}$/` retornarlo directo; si es timestamp ISO, formatear con `Intl.DateTimeFormat('en-CA', { timeZone: 'America/Caracas', year: 'numeric', month: '2-digit', day: '2-digit' })`. Implementar las funciones puras de `casheaCalculations.ts` siguiendo las fórmulas de `docs/specs/cashea-architecture.md` §1.2–§1.3.

- [x] **Step 5: Ejecutar tests unitarios y selftest de dominios**

Run: `pnpm vitest run src/lib/dates.spec.ts src/lib/shared/casheaCalculations.spec.ts && pnpm agents:docs`
Expected: PASS en todos los casos y `check-agents-docs` selftest OK.

- [x] **Step 6: Commit**

```bash
git add scripts/agents-domains.json docs/agents/cashea.md src/lib/dates.ts src/lib/dates.spec.ts src/lib/shared/enums/casheaTypes.ts src/lib/shared/casheaCalculations.ts src/lib/shared/casheaCalculations.spec.ts
git commit -m "feat(cashea): add domain rules and Excel-verified calculation engine"
```

---

### Task 2: Esquema Relacional Drizzle (`cashea.ts`, `sales`, `changeHistory`) y Migración `0056`

**Files:**
- Create: `src/lib/server/db/schema/cashea.ts`
- Modify: `src/lib/server/db/schema/sales.ts:77-82`
- Modify: `src/lib/server/db/schema/index.ts:29-38`
- Modify: `src/lib/server/db/schema/changeHistory.ts:64-90`
- Modify: `src/lib/components/history/display-utils.ts:300-310`
- Modify: `src/lib/components/history/display-utils.spec.ts`
- Modify: `docs/agents/sales.md`, `docs/agents/history.md`
- Create: `drizzle/0056_cashea-foundations.sql` (y snapshot en `drizzle/meta/` vía `drizzle-kit generate`)

**Interfaces:**
- Consumes: `CasheaOrderStatus`, `CasheaTrancheStatus` de `src/lib/shared/enums/casheaTypes.ts`; `purchasePaymentMethodEnum` de `./purchaseOrders`; `sales` de `./sales`; `users` de `./users`.
- Produces:
  - Tablas exportadas: `casheaPlans`, `casheaOrders`, `casheaTranches`, `casheaSettlements` + tipos `$inferSelect` / `$inferInsert` (`CasheaPlan`, `NewCasheaPlan`, `CasheaOrder`, `NewCasheaOrder`, `CasheaTranche`, `NewCasheaTranche`, `CasheaSettlement`, `NewCasheaSettlement`).
  - `sales.casheaFinancedAmountUsd` (`doublePrecision('cashea_financed_amount_usd').notNull().default(0)`).
  - `EntityType` ampliado con `'cashea_plan' | 'cashea_order' | 'cashea_settlement'`.

- [x] **Step 1: Escribir test en `src/lib/components/history/display-utils.spec.ts` para etiquetas de auditoría de Cashea**

Verificar `getFieldLabel('cashea_plan', 'techServiceRatePct') === '% Servicio tecnológico'`, `getFieldLabel('cashea_order', 'financedAmountUsd') === 'Monto financiado ($)'` y `getFieldLabel('cashea_settlement', 'actualReceivedUsd') === 'Monto recibido ($)'`.

- [x] **Step 2: Ejecutar Vitest para confirmar fallo**

Run: `pnpm vitest run src/lib/components/history/display-utils.spec.ts`
Expected: FAIL (tipos y labels aún no existen).

- [x] **Step 3: Implementar `src/lib/server/db/schema/cashea.ts`, actualizar `sales.ts`, `index.ts`, `changeHistory.ts` y `display-utils.ts`**

Puntos exactos del schema en `cashea.ts`:
- `casheaSettlementsNumberSeq = pgSequence('cashea_settlements_number_seq')`.
- `casheaPlans`: `id`, `code` (`varchar(50)` unique), `name` (`varchar(120)`), `description` (`varchar(500)`), `techServiceRatePct`, `factoringRatePct`, `ivaRatePct` (default `16`), `islrRetentionRatePct` (default `2`), `allowedInstallments` (`integer('allowed_installments').array().notNull()`), `defaultInstallments` (`integer`), `defaultInitialPct` (`doublePrecision`, nullable), `isDefault` (`boolean` default `false`), `isActive` (`boolean` default `true`), `sortOrder` (`integer` default `0`), `createdAt`, `updatedAt`. `uniqueIndex('uq_cashea_plans_single_active_default').on(table.isDefault).where(sql\`${table.isDefault} = true AND ${table.isActive} = true\`)`.
- `casheaOrders`: `saleId` (`uuid` unique FK → `sales.id` `onDelete: 'restrict'`), `planId` (FK → `casheaPlans.id` `onDelete: 'restrict'`), `casheaReference` (`varchar(100)`), `snapshotPlanName`, `snapshotTechServiceRatePct`, `snapshotFactoringRatePct`, `snapshotIvaRatePct`, `snapshotIslrRetentionRatePct`, `installmentsCount`, `tranchesCount`, `orderDate` (`date`), `orderTotalUsd`, `initialAmountUsd`, `financedAmountUsd`, `techServiceBaseUsd`, `techServiceIvaUsd`, `techServiceIslrRetainedUsd`, `techServiceTotalUsd`, `totalFactoringFeeUsd`, `totalExpectedNetUsd`, `truncationRule` (`varchar(20)`), `status` (`casheaOrderStatusEnum` default `'OPEN'`), `isHistoricalBackfill` (`boolean` default `false`), `notes`, `cancelledAt`, `cancelledById`, `cancellationNotes`, `createdAt`, `updatedAt`.
- `casheaSettlements`: `settlementNumber` (`default(sql\`nextval('cashea_settlements_number_seq')\`)` unique), `cycleStartDate` (`date`), `cycleEndDate` (`date`), `expectedPayoutDate` (`date`), `paidAt` (`timestamptz`), `paymentMethod` (`default('TRANSFERENCIA_BS')`), `bankName` (`varchar(80)` default `'BNC'`), `bankReference` (`varchar(100)` not null), `tranchesCount`, `grossFinancedUsd`, `techServiceBaseUsd`, `techServiceIvaUsd`, `techServiceIslrRetainedUsd`, `techServiceTotalUsd`, `factoringTotalUsd`, `totalCommissionsUsd`, `expectedNetUsd`, `manualAdjustmentUsd` (`doublePrecision` not null default `0`), `adjustmentNotes` (`varchar(1000)` nullable), `receivedAmountVes` (`doublePrecision` nullable), `settlementExchangeRate` (`doublePrecision` nullable), `actualReceivedUsd` (`doublePrecision` not null), `roundingAdjustmentUsd` (`doublePrecision` not null), `isHistoricalBackfill` (`boolean` default `false`), `notes` (`varchar(1000)`), `settledById` (FK `users.id` restrict), `voidedAt`, `voidedById` (FK `users.id` set null), `voidReason` (`varchar(500)`), `createdAt`, `updatedAt`.
- `casheaTranches`: `casheaOrderId` (FK `casheaOrders.id` cascade), `saleId` (FK `sales.id` restrict), `trancheNumber`, `installmentsCovered` (default `3`), `cycleOffsetWeeks`, `cycleStartDate` (`date`), `cycleEndDate` (`date`), `expectedPayoutDate` (`date`), `snapshotFactoringRatePct`, `snapshotIvaRatePct`, `snapshotIslrRetentionRatePct`, `grossAmountUsd`, `techServiceBaseUsd`, `techServiceIvaUsd`, `techServiceIslrRetainedUsd`, `techServiceTotalUsd`, `factoringFeeUsd`, `expectedNetUsd`, `status` (`casheaTrancheStatusEnum` default `'PENDING'`), `settlementId` (nullable FK `casheaSettlements.id` set null), `settledAt` (`timestamptz`), `createdAt`, `updatedAt`; `uniqueIndex('uq_cashea_tranches_order_number').on(table.casheaOrderId, table.trancheNumber)` e índice `(cycleStartDate, status)`.

- [x] **Step 4: Generar migración Drizzle `0056` y añadir seed idempotente de los 5 planes iniciales**

Ejecutar `DATABASE_URL=postgresql://dummy pnpm drizzle-kit generate --name=cashea-foundations` y anexar al final del SQL generado un `INSERT INTO "cashea_plans" (...) VALUES ... ON CONFLICT ("code") DO NOTHING;` con los 6 planes base:
1. `STANDARD_5_4` (`Estándar (5% + 4%)`, tech `5`, factoring `4`, cuotas `{3,6}`, default `3`, inicial `40`, `is_default = true`, `is_active = true`, orden `10`)
2. `NIVEL_6` (`Nivel 6 / Sin Inicial (5% + 4%)`, tech `5`, factoring `4`, cuotas `{3,6}`, default `3`, inicial `0`, `is_default = false`, `is_active = true`, orden `20`)
3. `PRIMEROS_6` (`Los Primeros 6 (5% + 4%)`, tech `5`, factoring `4`, cuotas `{3,6}`, default `6`, inicial `NULL`, `is_default = false`, `is_active = true`, orden `30`)
4. `REMOTE_4_4` (`Remote / Link de Pago (4% + 4%)`, tech `4`, factoring `4`, cuotas `{3,6}`, default `3`, inicial `40`, `is_default = false`, `is_active = true`, orden `40`)
5. `CLUB_6_SEP_4_4` (`Club de los 6 / Promo Sep (4% + 4%)`, tech `4`, factoring `4`, cuotas `{3,6}`, default `6`, inicial `NULL`, `is_default = false`, `is_active = false`, orden `85`)
6. `VENEZUELA_CREO_EN_TI_4_24` (`Venezuela Creo en Ti (4% + 2.4%)`, tech `4`, factoring `2.4`, cuotas `{3,6}`, default `6`, inicial `NULL`, `is_default = false`, `is_active = false`, orden `90`)

Actualizar `docs/agents/sales.md` y `docs/agents/history.md`.

- [x] **Step 5: Verificar tipado y unit tests**

Run: `pnpm vitest run src/lib/components/history/display-utils.spec.ts && pnpm check`
Expected: PASS (`0 errors` en `svelte-check`).

- [x] **Step 6: Commit**

```bash
git add src/lib/server/db/schema/cashea.ts src/lib/server/db/schema/sales.ts src/lib/server/db/schema/index.ts src/lib/server/db/schema/changeHistory.ts src/lib/components/history/display-utils.ts src/lib/components/history/display-utils.spec.ts drizzle/ docs/agents/sales.md docs/agents/history.md
git commit -m "feat(cashea): add Drizzle schema, sales financed column, and 0056 migration"
```

---

### Task 3: Schemas Zod, Queries DB, Core Transaccional y Remotes de `cashea_plans`

**Files:**
- Create: `src/lib/schemas/cashea.ts`
- Test: `src/lib/schemas/cashea.spec.ts`
- Create: `src/lib/server/db/queries/cashea/plans.ts`
- Create: `src/lib/server/cashea/plansCore.ts`
- Test: `src/lib/server/cashea/plansCore.int.spec.ts`
- Create: `src/lib/remote/cashea/plans.remote.ts`

**Interfaces:**
- Consumes: `casheaPlans`, `casheaOrders`, `type CasheaPlan` de `$lib/server/db/schema/cashea`; `partialUpdate` de `$lib/schemas/common/partialUpdate`; `buildChangedFields`, `hasChangedFields` de `$lib/shared/buildChangedFields`; `auditService` de `$lib/server/audit`; `ActionContext` de `$lib/server/actionContext`.
- Produces:
  - `src/lib/schemas/cashea.ts`: `CreateCasheaPlanSchema`, `UpdateCasheaPlanSchema`, `ListCasheaPlansSchema`, `CasheaPlanIdSchema`, `ToggleCasheaPlanActiveSchema` + tipos inferidos.
  - `src/lib/server/db/queries/cashea/plans.ts`: `DEFAULT_CASHEA_PLANS`, `seedDefaultCasheaPlans(executor?)`, `getCasheaPlans(opts?, executor?)`, `findCasheaPlanById(id, executor?)`, `findCasheaPlanByCode(code, executor?)`, `findCasheaPlanByName(name, executor?)`, `insertCasheaPlan(data, executor?)`, `updateCasheaPlan(id, data, executor?)`, `clearDefaultCasheaPlans(excludeId, executor?)`.
  - `src/lib/server/cashea/plansCore.ts`: `createCasheaPlanCore`, `updateCasheaPlanCore`, `setDefaultCasheaPlanCore`, `toggleCasheaPlanActiveCore` (retornando `{ success: true, plan } | { success: false, error }`).
  - `src/lib/remote/cashea/plans.remote.ts`: `listCasheaPlans` (`query`), `createCasheaPlanCommand`, `updateCasheaPlanCommand`, `setDefaultCasheaPlanCommand`, `toggleCasheaPlanActiveCommand` (`command`).

- [x] **Step 1: Escribir specs fallidos (`src/lib/schemas/cashea.spec.ts` y `src/lib/server/cashea/plansCore.int.spec.ts`)**

En `cashea.spec.ts` probar:
- `code` normalizado a mayúsculas (`^[A-Z0-9_]{2,50}$`), tasas `0..100`, `allowedInstallments` subconjunto no vacío de `[3, 6, 9]` sin duplicados, rechazo cuando `defaultInstallments` no pertenece a `allowedInstallments`, rechazo cuando `isDefault: true` y `isActive: false`, y que `UpdateCasheaPlanSchema.parse({ id })` NO inyecta defaults (`ivaRatePct`, `isActive`, `isDefault` quedan `undefined` gracias a `partialUpdate`).

En `plansCore.int.spec.ts` (Postgres real / Testcontainers, validando también la migración `0056`):
- `seedDefaultCasheaPlans()` inserta los 6 planes de forma idempotente (4 activos + 2 históricos inactivos `CLUB_6_SEP_4_4` y `VENEZUELA_CREO_EN_TI_4_24`, con `STANDARD_5_4` como único `isDefault = true` y `PRIMEROS_6` con `allowedInstallments: [3, 6]` y `defaultInitialPct: null`).
- Promover `NIVEL_6` con `setDefaultCasheaPlanCore` o `createCasheaPlanCore({ isDefault: true })` limpia `STANDARD_5_4.isDefault -> false` en la misma transacción y audita en `change_history`.
- Intentar desactivar (`toggleCasheaPlanActiveCore({ id, isActive: false })` o `updateCasheaPlanCore`) el plan actualmente `isDefault = true` devuelve `{ success: false, error: 'Asigna otro plan predeterminado antes de desactivar este plan' }`.
- Intentar marcar como predeterminado un plan inactivo devuelve error controlado.
- DT26: `updateCasheaPlanCore({ id: nivel6.id, name: 'Nivel 6 Promo' })` conserva intactos `defaultInitialPct: 0` (no lo vuelve `null`), `techServiceRatePct: 5` y `allowedInstallments: [3, 6]`; un update sin cambios reales no dispara escritura ni fila extra en `change_history`.
- Permisos: `SELLER` recibe error de permisos al intentar crear/editar/activar planes.

- [x] **Step 2: Ejecutar specs para verificar fallo**

Run: `pnpm vitest run src/lib/schemas/cashea.spec.ts`
Expected: FAIL (`Cannot find module './cashea'`).

- [x] **Step 3: Implementar `schemas/cashea.ts`, `queries/cashea/plans.ts`, `server/cashea/plansCore.ts` y `remote/cashea/plans.remote.ts`**

Reglas clave en `plansCore.ts`:
- Solo `UserRole.ADMIN` o `UserRole.MANAGER` pueden mutar planes.
- Normalizar `allowedInstallments` ordenadas ascendentemente (`[...new Set(arr)].sort((a, b) => a - b)`).
- En `updateCasheaPlanCore`, validar sobre el estado fusionado `(nextAllowedInstallments, nextDefaultInstallments, nextIsActive, nextIsDefault)` antes de abrir `db.transaction(tx)` y re-verificar unicidad dentro de la `tx`. Para `defaultInitialPct`: `undefined` = no tocar, `null` = limpiar sugerencia, `0` = conservar `0%` exacto.

- [x] **Step 4: Ejecutar unit tests e integration tests (Testcontainers + migración `0056`)**

Run: `pnpm vitest run src/lib/schemas/cashea.spec.ts && pnpm test:integration`
Expected: PASS en `cashea.spec.ts` y en toda la suite de integración (incluyendo `plansCore.int.spec.ts` sobre Postgres 16 migrado con `0056`).

- [x] **Step 5: Commit**

```bash
git add src/lib/schemas/cashea.ts src/lib/schemas/cashea.spec.ts src/lib/server/db/queries/cashea/plans.ts src/lib/server/cashea/plansCore.ts src/lib/server/cashea/plansCore.int.spec.ts src/lib/remote/cashea/plans.remote.ts
git commit -m "feat(cashea): add plans schemas, queries, transactional core, and remotes"
```

---

### Task 4: UI Administrativa de Planes Cashea (`/cashea/plans`) y Navegación

**Files:**
- Modify: `src/lib/shared/routes.ts:22-28`
- Modify: `src/lib/components/layout/Sidebar.svelte:3-21,39-57`
- Create: `src/routes/(app)/cashea/+page.server.ts`
- Create: `src/routes/(app)/cashea/plans/+page.server.ts`
- Create: `src/routes/(app)/cashea/plans/+page.svelte`
- Create: `src/lib/components/cashea/plans/CasheaPlansTable.svelte`
- Create: `src/lib/components/cashea/plans/CasheaPlanFormModal.svelte`
- Modify: `docs/agents/cashea.md` (actualizar endpoints y componentes reales creados)

**Interfaces:**
- Consumes: `listCasheaPlans`, `createCasheaPlanCommand`, `updateCasheaPlanCommand`, `setDefaultCasheaPlanCommand`, `toggleCasheaPlanActiveCommand` de `$lib/remote/cashea/plans.remote`; `getCasheaPlans` de `$lib/server/db/queries/cashea/plans`; `computeCasheaOrderBreakdown` de `$lib/shared/casheaCalculations`; `CasheaIsotipo` de `$lib/components/branding/CasheaIsotipo.svelte`; `ChangeHistoryModal` de `$lib/components/history/ChangeHistoryModal.svelte`; `TriggerTooltip` de `$lib/components/ui/TriggerTooltip.svelte`.
- Produces: Ruta `/cashea` (redirige a `/cashea/plans` en PR 1) y `/cashea/plans` accesible a `ADMIN` y `MANAGER`.

- [x] **Step 1: Agregar `/cashea` a `ADMIN_ITEMS` en `routes.ts` e icono `CreditCard` en `Sidebar.svelte`, más redirect en `src/routes/(app)/cashea/+page.server.ts`**

En `routes.ts`, insertar `{ href: '/cashea', label: 'Cashea', icon: 'cashea' }` en `ADMIN_ITEMS`. En `Sidebar.svelte`, mapear `'cashea': CreditCard` de `@lucide/svelte`. En `src/routes/(app)/cashea/+page.server.ts`, aplicar `requirePageRole(locals, UserRole.ADMIN, UserRole.MANAGER)` y `redirect(302, '/cashea/plans')`.

- [x] **Step 2: Construir `CasheaPlanFormModal.svelte` y `CasheaPlansTable.svelte` (cada uno <280 líneas, sin barrels)**

- `CasheaPlanFormModal.svelte`:
  - Campos: Nombre, Código (`STANDARD_5_4` auto-sugerido en alta, editable en mayúsculas), Descripción, `% Servicio Tecnológico`, `% Factoring`, `% IVA` (16), `% Retención ISLR` (2), checkboxes de cuotas permitidas (`3`, `6`, `9`), cuota por defecto, `% Inicial sugerida` (vacío = libre, `0` = sin inicial, `40` = estándar) y switch `Plan predeterminado` (cuando está activo).
  - Tarjeta de **Vista previa en vivo sobre orden ejemplo de `$100.00`** usando `computeCasheaOrderBreakdown` en `$derived` (muestra Inicial, Financiado, Serv. Tec. Neto con IVA/ISLR, Factoring y Neto estimado).
  - Botón guardar con `TriggerTooltip` (`{#snippet saveTrigger({ props })}` + `{...props} type="submit" aria-disabled={!canSubmit}`) listando campos faltantes/inválidos.
- `CasheaPlansTable.svelte`:
  - Muestra código mono, nombre + badge `Predeterminado` (dorado) + estado `Activo` / `Inactivo (Histórico)`, tasas en `font-mono tabular-nums`, pills de cuotas (`3c`, `6c`, `9c`), inicial sugerida y menú/botones de acción: **Editar**, **Predeterminado**, **Activar/Desactivar** (con `TriggerTooltip` explicativo si es el plan predeterminado actual) e **Historial** (`ChangeHistoryModal` con `entityType="cashea_plan"`).

- [x] **Step 3: Construir `src/routes/(app)/cashea/plans/+page.server.ts` y `+page.svelte`**

SSR inicial con `getCasheaPlans({ includeInactive: true })`, búsqueda reactiva + toggle «Mostrar planes históricos/inactivos» vía `listCasheaPlans` remote, header con `CasheaIsotipo` y botón «Nuevo Plan». Actualizar `docs/agents/cashea.md` con rutas y remotes definitivos.

- [x] **Step 4: Validar componentes Svelte con `svelte-autofixer` / `svelte-check` y correr todos los gates del repositorio**

Run:
```bash
pnpm check && pnpm lint && pnpm test:unit && bash scripts/check-file-size.sh && pnpm agents:coverage && pnpm agents:docs
```
Expected: PASS limpio en todos los gates (`0 errors`, `0 files unmapped`, `size-gate OK`).

- [x] **Step 5: Commit**

```bash
git add src/lib/shared/routes.ts src/lib/components/layout/Sidebar.svelte src/routes/\(app\)/cashea/ src/lib/components/cashea/ docs/agents/cashea.md
git commit -m "feat(cashea): add Cashea plans admin UI and navigation"
```
