import {configuredCatalogRecordRouter} from './catalog-records/configured-router.js';
import { JobStorageError } from "./job-dynamo-codec.js";
import { statusProofingEnabled } from "./status-proof-capability.js";
import { statusHandoffUrl } from "./proof/status-handoff.js";
import { freshStatusProofSummary } from "./proof/status-fresh-summary.js";
import { createStatusProofView } from "./proof/status-view-service.js";
import { validateEcommSubmitIdentity } from './json-intake/ecomm-submit-validation.js';
import { preflightSubmitDocuments } from "./json-intake/prepaid-submit.js";
import { getIntakeVisibilityConfig } from "./intake-visibility-config.js";
import { observeWrikePreparation } from "./wrike-preparation-observer.js";
import {
  DEFAULT_PUBLIC_STATUS_EXPIRED_TOKEN_RETENTION_DAYS,
  DEFAULT_PUBLIC_STATUS_TOKEN_DAYS,
  publicStatusTokenDeadlines
} from "./public-status-token-policy.js";
import { discoverWrikeCaptureScope } from "./wrike-capture-discovery.js";
import { createSharedWrikeCapture } from "./wrike-shared-capture.js";
import { recordWrikeIntentObservation, reserveWrikeCursorAttempt, readIntakeRecoverySnapshot } from "./store.js";
import cors from "cors";
import { createIntakeExceptionsRouter } from "./intake-exceptions-router.js";
import { createIntakeDeliveryReviewRouter } from "./intake-delivery-review-router.js";
import { reconcileStoredIntakeDelivery } from "./store.js";
import { readWrikeIntakeFeedbackScope } from "./store.js";
import { getIntakeStatusRepairConfig, runIntakeStatusRepairs } from "./intake-status-repair-runtime.js";
import { intakeLedger, listIntakeAttemptsPage, listIntakeDeliveriesPage, readStore } from "./store.js";
import { createWrikeAssuranceCycle, getWrikeAssuranceCaptureConfig, withWrikeAssuranceConnection, wrapWrikeAssurancePreparation } from "./wrike-assurance-coordinator.js";
import { observeWrikeShadow, type WrikeShadowInput } from "./wrike-shadow-observation.js";
import express, { type NextFunction, type Request, type Response } from "express";
import { applicationDefault, cert, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import {
  enrichLiftCustomers,
  parseLiftCustomerCsv,
  parseLiftCustomerStatusJson,
  type LiftCustomer,
  type LiftCustomerDirectory
} from "@pathfinder/customer-directory";
import {
  canonicalFieldRegistry,
  canonicalRegistryMetadata,
  sampleCanonicalOrder,
  validateCanonicalOrder,
  type CanonicalFieldDataType,
  type CanonicalFieldDefinition,
  type CanonicalFieldSection,
  type ValidationMessage
} from "@pathfinder/canonical";
import {
  applyValueNormalizationToLiftPayload,
  applyLiftOrderOutputMappings,
  buildLiftPackageDetailsUrl,
  buildLiftOrderLookupUrl,
  buildLiftProofReportUrl,
  buildLiftShippingReportUrl,
  buildLiftSubmitRequest,
  generateLiftPayload,
  maskLiftSubmitRequest,
  prepareLiftOrderDateFormat,
  submitLiftOrder,
  validateLiftPayload,
  type LiftOrderDocumentOutputFields,
  type LiftOrderPayload,
  type LiftSubmitMockScenario,
  type LiftSubmitRequest,
  type LiftSubmitTransportMode,
  type LiftTargetConfig
} from "@pathfinder/lift-adapter";
import {
  buildOrderRollupShipmentSummary,
  isExplicitLiftOrderAbsence,
  isLiftCancelledLine,
  liftLineProofApprovalDisposition,
  matchLiftLineRecord,
  normalizeLiftOrderLookupPayload,
  toCustomerSafeOrderRollupDestination,
  toCustomerSafeOrderRollupPackage,
  type NormalizedLiftOrderLine,
  type OrderRollupDataSource,
  type OrderRollupIssue,
  type OrderRollupSourceStatus
} from "@pathfinder/order-rollup";
import {
  toCustomerSafeOrderRollupProof,
  toOrderRollupProofProjection,
  type ProofOrder
} from "@pathfinder/proof-domain";
import {
  SOURCE_CONNECTOR_DEFINITIONS,
  getSourceConnectorDefinition,
  type CustomerSourceConnection,
  type SourceConnectionEnvironment,
  type SourceConnectionStatus,
  type SourceConnectorProvider
} from "@pathfinder/source-connections";
import { projectLastMeaningfulActivity, projectLiftCreation } from "./job-operational-timestamps.js";
import { allowedLiftProofAssetUrl, boundStatusProofIdentity, matchingStatusProof, StatusProofBusyError, StatusProofReportCache } from "./public-status-proof-assets.js";
import {
  appendOrderNameRetrySuffix,
  applyOrderNameResolution,
  createDefaultOrderNameResolutionConfig,
  mapSourceRowsToCanonicalOrder,
  normalizeOrderNameResolutionConfig,
  parseWorkbookArrayBuffer,
  sampleSourceGrid,
  validateOrderNameResolution,
  type FieldMapping,
  type ParsedSourceRow,
  type ParsedWorkbookSheet,
  type SourceGrid
} from "@pathfinder/templates";
import {
  buildWrikeAuthorizationUrl,
  checkWrikeOAuthConnection,
  discoverApprovedWrikeTask,
  discoverScopedWrikeIntakeTasks,
  discoverWrikeCustomFields,
  exchangeWrikeAuthorizationCode,
  fetchQualifiedWrikeWorkbookSources,
  getWrikeContractReadiness,
  normalizeWrikeHost,
  normalizeWrikeSourceConfig,
  postWrikeTaskComment,
  prepareWrikeLiftOrderDocumentPatch,
  verifyWrikeTaskTriggerStatus,
  WrikeConnectionError,
  type WrikeLiftDocumentPublication,
  type WrikeLiftSourceEvidenceBinding,
  type WrikeOAuthCredentials,
  type WrikePrequalifiedTaskScope,
  type WrikeScopedIntakeDiscoveryResult,
  type WrikeWorkbookExtension
} from "@pathfinder/wrike-adapter";
import {
  loadWrikeReferenceProofEvidence,
  loadWrikeWorkbookEvidence,
  persistWrikeReferenceProofEvidence,
  persistWrikeWorkbookEvidence,
  WrikeSourceEvidenceError,
  type WrikeWorkbookEvidenceRecord
} from "./wrike-source-evidence.js";
import { createWrikeReferenceProofZip } from "./wrike-reference-proof-zip.js";
import {
  getWrikeLiftDocumentPublicationConfig,
  publishWrikeLiftSourceDocument,
  WrikeLiftDocumentPublicationError
} from "./wrike-lift-document-publication.js";
import {
  prepareWrikeManualIntake,
  wrikeManualIntakePreviewDiagnostic,
  type WrikeManualIntakeFailure
} from "./wrike-manual-intake.js";
import {
  authorizeWrikeOrderRehearsal,
  getWrikeOrderRehearsalConfig,
  WrikeOrderRehearsalError
} from "./wrike-order-rehearsal.js";
import {
  buildWrikeScheduledCandidatePreparationError,
  filterPreviouslyConfirmedWrikeScheduledCandidates,
  findWrikeSourceTaskSiblingJobs,
  getWrikeScheduledIntakeConfig,
  runWrikeScheduledIntake,
  runWrikeScheduledSubmits,
  runWrikeScheduledStatusWritebacks,
  wrikeScheduledDuplicateNameRecoveryTitle,
  wrikeScheduledOrderTitleForTask,
  wrikeMappingReevaluationBlockReason,
  type WrikeScheduledOrderCandidate
} from "./wrike-scheduled-intake.js";
import {
  buildCandidateFailureDetails,
  type WrikeScheduledIntakeCompletionResult
} from "./wrike-scheduled-telemetry.js";
import { buildScheduledSubmissionHealth } from "./wrike-scheduled-health.js";
import {
  resolveScheduledUncertainProviderOrderNumber,
  ScheduledUncertainReconciliationError,
  selectScheduledUncertainAttempt,
  verifyScheduledUncertainProviderOrder
} from "./wrike-scheduled-reconciliation.js";
import { createWrikeTimeoutRecovery } from "./wrike-timeout-recovery.js";
import {
  groupWrikeSourceOrders,
  selectWrikeSourceOrderAnchor,
  wrikeSourceOrderHasPossibleTransport,
  wrikeSourceOrderKey
} from "./wrike-source-orders.js";
import {
  assessWrikeSourceOrderImpact,
  buildWrikeSourceOrderImpact,
  hasRecordedWrikeSourceOrderReviewVersion,
  type WrikeSourceOrderImpactAssessment
} from "./wrike-source-order-impact.js";
import {
  archiveImportMethod,
  associateJobWithLiftOrder,
  prepareWrikeStatusWriteback,
  addCanonicalRegistryCustomField,
  applyProductMappingReplacement,
  bulkUpsertProductMappings,
  CatalogPresetValidationError,
  consumePublicIntakeEmailVerification,
  createCustomerSourceConnection,
  createDefaultPublicIntakeConfig,
  createNeutralProductResolutionConfig,
  deleteTarget,
  deleteCatalogPreset,
  deleteCanonicalRegistryCustomField,
  getCanonicalRegistryGovernance,
  getCanonicalRegistryOverrides,
  getCanonicalRegistryUsageByPath,
  getOrCreateWorkspace,
  getWorkspace,
  findCustomerSourceConnection,
  findCustomerSourceConnectionById,
  finalizeReservedSubmitAttempt,
  getTarget,
  listProductMappings,
  listCatalogPresets,
  listLiftUnitCatalog,
  listJobs,
  listWrikeOperationsSnapshots,
  listSubmitAttemptsForJob,
  listTargets,
  transitionWrikeStatusWriteback,
  getJob,
  getOrderStatusToken,
  getPublicIntakeEmailVerification,
  getPublicIntakeMethodByKey,
  getPublicOrderStatusSnapshot,
  getPublicOrderStatusSnapshots,
  getSubmitAttemptByIdempotencyKey,
  maskTargetConfig,
  persistOrderStatusToken,
  persistPublicIntakeEmailVerification,
  persistJobSnapshot,
  persistPreviewJob,
  createUnreservedPathfinderOrderNumberCandidate,
  persistPublicOrderStatusSnapshot,
  persistSubmitAttempt,
  persistWrikeOperationsSnapshot,
  recordWrikeSourceOrderReviewDisposition,
  reserveSubmitAttempt,
  rebindActiveOrderStatusTokensForJob,
  previewProductMappingReplacement,
  ProductMappingValidationError,
  ProductMappingReplacementConflictError,
  ProductMappingReplacementValidationError,
  PublicIntakeLifecycleError,
  reservePathfinderOrderNumber,
  rollbackProductMappingReplacement,
  revokeImportMethodPublicIntakeKey,
  rotateImportMethodPublicIntakeKey,
  setJobsArchived,
  WrikeStatusWritebackConflictError,
  WrikeSourceOrderReviewConflictError,
  WorkspacePersistenceConflictError,
  updateProductMapping,
  upsertCatalogPreset,
  updateImportMethod,
  updateCanonicalRegistryFieldOverride,
  updateCustomerSourceConnection,
  updateOutputRoute,
  updateStatusAccessPolicy,
  updateCustomerProofCapabilityPolicy,
  withPathfinderStoreReadScope,
  verifyCustomerProofCustomerIdentity,
  resolveCustomerProofCapabilityForOrder,
  upsertCustomerProofOrderOverride,
  removeCustomerProofOrderOverride,
  CustomerProofCapabilityConflictError,
  CustomerProofCapabilityPersistenceError,
  CustomerProofCapabilityValidationError,
  updateTarget,
  TargetInUseError,
  TargetNotFoundError,
  LiftProductCatalogCollisionError,
  LiftProductCatalogPersistenceError,
  LiftOrderAssociationConflictError,
  renameCanonicalRegistryCustomField,
  upsertLiftProductCatalog,
  type CustomerProductMapping,
  type LiftCatalogPreset,
  type CanonicalFieldOverride,
  type CanonicalFieldUsageSummary,
  type ImportMethod,
  type JobRecoveryAuditEntry,
  type LiftUnitCatalogItem,
  type LiftOrderAssociationVerification,
  type OutputRoute,
  type ProductMappingStatus,
  type ProductResolutionConfig,
  type ProductResolutionResult,
  type ProcessingJobPreview,
  type PublicIntakeConfig,
  type PublicIntakeEmailVerificationRecord,
  type PathfinderCustomerWorkspace,
  type PublicOrderStatusSnapshot,
  type OrderStatusTokenRecord,
  type StatusAccessPolicy,
  type StatusProofVisibility,
  type CustomerProofCapabilityPolicy,
  type CustomerProofOrderOverride,
  type SubmitCertificationActionKey,
  type SubmitCertification,
  type SubmitCertificationItem,
  type SubmitAttempt,
  type WrikeOperationsSnapshot,
  type SubmitAttemptStatus,
  type SubmitProfile,
  type TargetConfig,
  type TargetEnvironment
} from "./store.js";
import { buildJobListPage, compactWorkspaceJobs } from "./job-list.js";
import {
  assertReviewedSubmitIntegrity,
  buildSubmitIdempotencyKey,
  buildSubmitIntegritySnapshot,
  classifySubmitAttemptState,
  submitAttemptId,
  SubmitIntegrityError
} from "./submit-integrity.js";
import { getPathfinderPersistenceRuntimeConfig } from "./runtime-config.js";
import {
  buildPublicStatusSourceStatus,
  customerSafeIssuesFromSourceStatus,
  mergePublicStatusRefresh,
  publicStatusProofAssetCandidates,
  summarizePublicStatusRefresh,
  type PublicStatusSourceOutcome,
  type PublicStatusRefreshState
} from "./public-status-refresh.js";
import {
  buildPublicIntakeVerificationEmail,
  buildStatusLinkEmail,
  getEmailRuntimeConfig,
  maskEmailAddress,
  sendTransactionalEmail,
  type TransactionalEmailResult
} from "./email.js";
import { createProofAdminRouter } from "./proof/router.js";
import { createOperationsRouter } from "./operations/router.js";
import {
  listCustomerCapabilityProofGrants,
  listOrderProofGrants,
  revokeProofGrantForCapabilityChange
} from "./proof/access-service.js";
import { getProofRuntimeConfig } from "./proof/runtime-config.js";
import { getProofOrder } from "./proof/store.js";
import { syncProofOrder } from "./proof/service.js";
import { BoundedSnapshotCache, CoalescedRefreshes } from "./order-snapshot-cache.js";
import {
  clearTargetEnvironmentProofingApi,
  readTargetEnvironmentProofingApi,
  saveTargetEnvironmentProofingApi,
  TargetProofingApiValidationError
} from "./lift-proofing-credentials.js";
import {
  readCustomerSourceConnectionSecrets,
  writeCustomerSourceConnectionSecrets,
  type WrikeConnectorSecrets
} from "./secrets-store.js";

export const app = express();
const port = Number(process.env.PORT || 3000);
const liftCustomerListEndpoint =
  process.env.LIFT_CUSTOMER_LIST_URL ??
  "https://admin.lifterp.com/ords/lifterp/lift/erp/flush/ondemand/91/CustomerContactLIst/LTL-Customer-List?offset=0";
const liftCustomerStatusEndpoint =
  process.env.LIFT_CUSTOMER_STATUS_URL ??
  "https://ltlco.lifterp.com/ords/lifterp/lift/erp/flush/ondemand/91/CustomerStatusJSON/CustomerStatusJSON?";
const liftProductCatalogBaseUrl =
  process.env.LIFT_PRODUCT_CATALOG_BASE_URL ?? "https://ltlco.lifterp.com/ords/api/lift/erp";
const publicStatusBaseUrl = process.env.PATHFINDER_PUBLIC_STATUS_BASE_URL ?? "https://status.vornan.co";
const wrikeConnectionTestEnabled = process.env.PATHFINDER_ENABLE_WRIKE_CONNECTION_TEST === "true";
const wrikeCustomFieldDiscoveryEnabled =
  process.env.PATHFINDER_ENABLE_WRIKE_CUSTOM_FIELD_DISCOVERY === "true";
const wrikeDiscoveryPreviewEnabled = process.env.PATHFINDER_ENABLE_WRIKE_DISCOVERY_PREVIEW === "true";
const wrikeWorkbookEvidenceEnabled =
  process.env.PATHFINDER_ENABLE_WRIKE_WORKBOOK_EVIDENCE === "true";
const wrikeEvidencePreviewEnabled =
  process.env.PATHFINDER_ENABLE_WRIKE_EVIDENCE_PREVIEW === "true";
const wrikeManualIntakeEnabled =
  process.env.PATHFINDER_ENABLE_WRIKE_MANUAL_INTAKE === "true";
const wrikeScheduledIntakeConfig = getWrikeScheduledIntakeConfig();
const [wrikeStatusWritebackEnabledValue = "false", wrikeStatusWritebackTaskId = "", wrikeStatusWritebackExpiresAt = ""] =
  (process.env.PATHFINDER_WRIKE_WB ?? "").split("|");
const wrikeStatusWritebackEnabled = wrikeStatusWritebackEnabledValue === "true";
const wrikeOrderRehearsalConfig = getWrikeOrderRehearsalConfig();
const wrikeLiftDocumentPublicationConfig = getWrikeLiftDocumentPublicationConfig();
const wrikeOAuthRedirectUri = process.env.PATHFINDER_WRIKE_OAUTH_REDIRECT_URI ??
  (process.env.PATHFINDER_RUNTIME === "lambda"
    ? "https://api.pathfinder.vornan.co/oauth/wrike/callback"
    : `http://127.0.0.1:${port}/oauth/wrike/callback`);
const pathfinderAppBaseUrl = process.env.PATHFINDER_APP_BASE_URL ??
  (process.env.PATHFINDER_RUNTIME === "lambda" ? "https://pathfinder.vornan.co" : "http://127.0.0.1:5183");
const wrikeOAuthStateTtlMs = 10 * 60 * 1000;
const publicStatusTokenDays = Number(
  process.env.PATHFINDER_PUBLIC_STATUS_TOKEN_DAYS ?? DEFAULT_PUBLIC_STATUS_TOKEN_DAYS
);
const publicStatusExpiredTokenRetentionDays = Number(
  DEFAULT_PUBLIC_STATUS_EXPIRED_TOKEN_RETENTION_DAYS
);
const maxPublicStatusOrdersPerRequest = 10;
const publicStatusReturnLink =
  process.env.PATHFINDER_PUBLIC_STATUS_RETURN_LINK === "true" &&
  process.env.PATHFINDER_STATUS_EMAIL_DEBUG_RETURN_LINK === "true" &&
  process.env.PATHFINDER_RUNTIME !== "lambda";
const publicStatusRateLimitWindowMs = Number(process.env.PATHFINDER_PUBLIC_STATUS_RATE_LIMIT_WINDOW_MS ?? 15 * 60 * 1000);
const publicStatusRateLimitMax = Number(process.env.PATHFINDER_PUBLIC_STATUS_RATE_LIMIT_MAX ?? 5);
const publicStatusCooldownMs = Number(process.env.PATHFINDER_PUBLIC_STATUS_COOLDOWN_MS ?? 60 * 1000);
const publicStatusRateLimitPepper =
  process.env.PATHFINDER_PUBLIC_STATUS_RATE_LIMIT_PEPPER ??
  process.env.FIREBASE_PROJECT_ID ??
  "pathfinder-public-status";
const publicStatusEmailMatchRequired = process.env.PATHFINDER_PUBLIC_STATUS_EMAIL_MATCH_REQUIRED !== "false";
const globalStatusAccessDomains = (process.env.PATHFINDER_PUBLIC_STATUS_GLOBAL_ALLOWED_DOMAINS ?? "")
  .split(",")
  .map((domain) => domain.trim().toLowerCase())
  .filter(Boolean);
const allowedCorsOrigins = (process.env.PATHFINDER_ALLOWED_ORIGINS ?? "http://127.0.0.1:5173,http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const requireFirebaseAuth = process.env.PATHFINDER_REQUIRE_AUTH === "true";
const allowedEmailDomains = (process.env.PATHFINDER_ALLOWED_EMAIL_DOMAINS ?? "ltlco.com,vornan.co")
  .split(",")
  .map((domain) => domain.trim().toLowerCase())
  .filter(Boolean);
const externalLiftSubmitEnabled = process.env.PATHFINDER_ENABLE_LIFT_SUBMIT === "true";
const liftSubmitTransportMode: LiftSubmitTransportMode =
  process.env.PATHFINDER_LIFT_TRANSPORT_MODE === "live"
    ? "live"
    : process.env.PATHFINDER_LIFT_TRANSPORT_MODE === "mock"
      ? "mock"
      : "dry_run";
const liftMockScenario: LiftSubmitMockScenario =
  process.env.PATHFINDER_LIFT_MOCK_SCENARIO === "auth_error" ||
  process.env.PATHFINDER_LIFT_MOCK_SCENARIO === "product_error" ||
  process.env.PATHFINDER_LIFT_MOCK_SCENARIO === "payload_error" ||
  process.env.PATHFINDER_LIFT_MOCK_SCENARIO === "duplicate_ext_id" ||
  process.env.PATHFINDER_LIFT_MOCK_SCENARIO === "duplicate_order_name" ||
  process.env.PATHFINDER_LIFT_MOCK_SCENARIO === "endpoint_error"
    ? process.env.PATHFINDER_LIFT_MOCK_SCENARIO
    : "accepted";
const liveCustomerSubmitAllowed = process.env.PATHFINDER_ALLOW_LIVE_CUSTOMER_SUBMIT === "true";
const localCustomerSeedUrl = process.env.PATHFINDER_CUSTOMER_SEED_FILE
  ? pathToFileURL(process.env.PATHFINDER_CUSTOMER_SEED_FILE)
  : new URL("../../../data/lift-customers.sample.csv", import.meta.url);
const publicStatusRateLimits = new Map<string, { count: number; resetAt: number; lastAt: number }>();
const publicIntakeRateLimits = new Map<string, { count: number; resetAt: number }>();
const publicIntakeRateLimitWindowMs = Number(process.env.PATHFINDER_PUBLIC_INTAKE_RATE_LIMIT_WINDOW_MS ?? 15 * 60 * 1000);
const publicIntakeRateLimitMax = Number(process.env.PATHFINDER_PUBLIC_INTAKE_RATE_LIMIT_MAX ?? 20);
const publicIntakeMaxFileBytes = Number(process.env.PATHFINDER_PUBLIC_INTAKE_MAX_FILE_BYTES ?? 5 * 1024 * 1024);
const publicIntakeEmailVerificationEnabled = process.env.PATHFINDER_PUBLIC_INTAKE_EMAIL_VERIFICATION_ENABLED === "true";
const publicIntakeEmailVerificationDebugCode =
  process.env.PATHFINDER_PUBLIC_INTAKE_EMAIL_DEBUG_RETURN_CODE === "true" &&
  process.env.PATHFINDER_RUNTIME !== "lambda";
const publicIntakeEmailVerificationTtlMs = Math.min(
  30 * 60 * 1000,
  Math.max(2 * 60 * 1000, Number(process.env.PATHFINDER_PUBLIC_INTAKE_EMAIL_VERIFICATION_TTL_MS ?? 10 * 60 * 1000))
);
const publicIntakeEmailVerificationMaxAttempts = Math.min(
  10,
  Math.max(1, Number(process.env.PATHFINDER_PUBLIC_INTAKE_EMAIL_VERIFICATION_MAX_ATTEMPTS ?? 5))
);
const publicIntakeEmailVerificationRateLimits = new Map<string, { count: number; resetAt: number }>();
const publicIntakeEmailVerificationRateLimitMax = Math.min(
  20,
  Math.max(1, Number(process.env.PATHFINDER_PUBLIC_INTAKE_EMAIL_VERIFICATION_RATE_LIMIT_MAX ?? 5))
);

app.use((_req, res, next) => {
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
});
app.use(cors({ origin: allowedCorsOrigins }));
app.use(express.json({ limit: "10mb" }));

async function readLocalCustomerSeed(): Promise<LiftCustomerDirectory> {
  const csv = await readFile(localCustomerSeedUrl, "utf8");
  return {
    customers: parseLiftCustomerCsv(csv),
    source: "local-seed",
    endpoint_url: liftCustomerListEndpoint,
    status_endpoint_url: liftCustomerStatusEndpoint,
    loaded_at: new Date().toISOString()
  };
}

async function findLiftCustomer(liftCustomerId: string) {
  const directory = await readLocalCustomerSeed();
  return (
    directory.customers.find((customer) => customer.lift_customer_id === liftCustomerId) ?? {
      lift_customer_id: liftCustomerId,
      customer_name: `Lift Customer ${liftCustomerId}`,
      customer_number: null,
      customer_type: null,
      customer_status: "Regular",
      sales_rep: null,
      default_invoice_email_address: null,
      created_date: null,
      crm_id: null,
      terms: null,
      terms_status: null,
      credit_limit: null,
      credit_hold: null,
      unpaid_total: null,
      available_credit: null
    }
  );
}

function valueAsString(value: unknown, fallback = "") {
  if (value === null || value === undefined) {
    return fallback;
  }
  const normalized = String(value).trim();
  return normalized.length ? normalized : fallback;
}

function normalizeProductKey(value: string) {
  return value
    .trim()
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_{2,}/g, "_");
}

function mappingIdFromKey(key: string) {
  return `product_${normalizeProductKey(key).toLowerCase() || "unmapped"}`;
}

function rowValue(row: ParsedSourceRow, column: string) {
  return row.values[column];
}

function productDimensionValue(row: ParsedSourceRow, dimension: "width" | "height") {
  const columns =
    dimension === "width"
      ? ["Final Size Width", "Final Width", "Width"]
      : ["Final Size Height", "Final Size Length", "Final Height", "Height", "Length"];

  return columns.map((column) => valueAsString(rowValue(row, column))).find(Boolean) ?? null;
}

function buildCompositeValue(row: ParsedSourceRow, columns: string[]) {
  return columns.map((column) => valueAsString(rowValue(row, column))).filter(Boolean).join("__");
}

function buildDisplayLabel(row: ParsedSourceRow, config: ProductResolutionConfig) {
  return (
    valueAsString(rowValue(row, "DESCRIPTION")) ||
    valueAsString(rowValue(row, config.source_column)) ||
    buildCompositeValue(row, config.composite_columns) ||
    `Row ${row.row_number}`
  );
}

function productKeyForRow(row: ParsedSourceRow, config: ProductResolutionConfig) {
  if (config.strategy === "direct_lift_unit_number") {
    return valueAsString(rowValue(row, config.direct_unit_number_column ?? config.source_column));
  }

  if (config.strategy === "composite_key") {
    return normalizeProductKey(buildCompositeValue(row, config.composite_columns));
  }

  const derived = normalizeProductKey(valueAsString(rowValue(row, config.source_column)));
  if (derived) {
    return `${config.prefix ?? ""}${derived}${config.suffix ?? ""}`;
  }

  return "";
}

function liftProductValue(value: unknown) {
  return value === null || value === undefined || value === "" ? null : String(value);
}

function liftProductNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function liftProductValues(value: unknown) {
  if (Array.isArray(value)) {
    return Array.from(new Set(value.map(liftProductValue).filter((item): item is string => Boolean(item))));
  }
  const normalized = liftProductValue(value);
  return normalized ? [normalized] : [];
}

function normalizeLiftProductPayloadItem(
  item: Record<string, unknown>,
  context: {
    targetId: string;
    environmentId?: string;
    companyId?: string | null;
  }
): LiftUnitCatalogItem {
  const productId = liftProductValue(item.productId ?? item.product_id);
  const unitNumberValue = item.unitNumber ?? item.unit_number;
  const liftedUnitNumbers = liftProductValues(item.unitNumbers ?? item.unit_numbers ?? unitNumberValue);
  const unitNumber =
    (Array.isArray(unitNumberValue) ? null : liftProductValue(unitNumberValue)) ??
    liftedUnitNumbers[0] ??
    null;
  const unitNumbers = Array.from(new Set([...(unitNumber ? [unitNumber] : []), ...liftedUnitNumbers]));
  const catalogId = liftProductValue(item.catalogId ?? item.catalog_id);
  const productName = liftProductValue(item.productName ?? item.product_name) ?? productId ?? unitNumber ?? "Unnamed Lift product";
  return {
    catalog_item_id: [
      context.targetId,
      context.companyId ?? "91",
      context.environmentId ?? "any-env",
      productId ? `product-${productId}` : unitNumber ? `unit-${unitNumber}` : `catalog-${catalogId ?? "unknown"}`,
      productName
    ]
      .join("-")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, ""),
    product_id: productId,
    unit_number: unitNumber,
    unit_numbers: unitNumbers,
    product_name: productName,
    company_id: context.companyId ?? "91",
    target_id: context.targetId,
    environment_id: context.environmentId ?? null,
    catalog_id: catalogId,
    catalog_name: liftProductValue(item.catalogName ?? item.catalog_name),
    accounting_item_code: liftProductValue(item.accountingItemCode ?? item.accounting_item_code),
    product_type: liftProductValue(item.productType ?? item.product_type),
    parent_product_id: liftProductValue(item.parentProductId ?? item.parent_product_id),
    unit_price: liftProductNumber(item.unitPrice ?? item.unit_price),
    quantity: liftProductNumber(item.quantity),
    attribute_1: liftProductNumber(item.attribute1 ?? item.attribute_1),
    attribute_2: liftProductNumber(item.attribute2 ?? item.attribute_2),
    material_id: liftProductValue(item.materialId ?? item.material_id),
    storage_type_id: liftProductValue(item.storageTypeId ?? item.storage_type_id),
    warehouse_location_id: liftProductValue(item.warehouseLocationId ?? item.warehouse_location_id),
    image_url: liftProductValue(item.imageUrl ?? item.image_url),
    status: liftProductValue(item.status) === "I" ? "Inactive" : "Active",
    category: liftProductValue(item.catalogName ?? item.catalog_name ?? item.productType ?? item.product_type),
    description: liftProductValue(item.productDescription ?? item.product_description),
    raw_payload: item,
    source: "Lift import",
    updated_at: new Date().toISOString()
  };
}

export function normalizeLiftProductPayloadItems(
  item: Record<string, unknown>,
  context: {
    targetId: string;
    environmentId?: string;
    companyId?: string | null;
  }
) {
  const parent = normalizeLiftProductPayloadItem(item, context);
  const components = Array.isArray(item.components)
    ? item.components.map((component) =>
        normalizeLiftProductPayloadItem(
          {
            ...(component as Record<string, unknown>),
            parentProductId:
              (component as Record<string, unknown>).parentProductId ??
              (component as Record<string, unknown>).parent_product_id ??
              parent.product_id
          },
          context
        )
      )
    : [];

  return [parent, ...components];
}

function liftProductQueryParams(reqQuery: Record<string, unknown>) {
  const allowedParams = new Map([
    ["product_id", "product_id"],
    ["product_name", "product_name"],
    ["catalog_id", "catalog_id"],
    ["catalog_name", "catalog_name"],
    ["accounting_item_code", "accounting_item_code"],
    ["product_type", "product_type"],
    ["parent_product_id", "parent_product_id"],
    ["status", "status"],
    ["fetchSize", "fetchSize"],
    ["fetch_size", "fetchSize"],
    ["limit", "fetchSize"],
    ["fetchOffset", "fetchOffset"],
    ["fetch_offset", "fetchOffset"],
    ["offset", "fetchOffset"]
  ]);
  const params = new URLSearchParams();

  allowedParams.forEach((liftKey, key) => {
    const value = reqQuery[key];
    if (typeof value === "string" && value.trim()) {
      const normalizedValue =
        liftKey === "status" && value.trim() === "Active"
          ? "A"
          : liftKey === "status" && value.trim() === "Inactive"
            ? "I"
            : value.trim();
      params.set(liftKey, normalizedValue);
    }
  });

  return params;
}

async function fetchLiftProductsFromTarget(target: TargetConfig, route: OutputRoute, query: Record<string, unknown>) {
  const environment =
    target.environments.find((candidate) => candidate.environment_id === route.environment_id) ??
    target.environments.find((candidate) => candidate.name === target.lift.active_environment);
  const user = environment?.credentials.User ?? target.lift.credentials.User;
  const password = environment?.credentials.Password ?? target.lift.credentials.Password;

  if (!user || !password || password === "********") {
    throw new Error("Lift product catalog refresh requires saved import credentials for the selected environment.");
  }

  const url = new URL(`${liftProductCatalogBaseUrl.replace(/\/+$/, "")}/api/v1/product-management/products`);
  const params = liftProductQueryParams(query);
  params.forEach((value, key) => url.searchParams.set(key, value));

  const response = await fetch(url, {
    headers: {
      Accept: "application/json",
      Authorization: `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`
    }
  });
  const body = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(`Lift product catalog refresh failed (${response.status}).`);
  }

  if (!Array.isArray(body)) {
    throw new Error("Lift product catalog response was not an array.");
  }

  return body.flatMap((item) =>
    normalizeLiftProductPayloadItems(item as Record<string, unknown>, {
      targetId: target.target_id,
      environmentId: environment?.environment_id,
      companyId: route.company_id ?? environment?.headers.Company ?? target.lift.headers.Company
    })
  );
}

type LiftProductCatalogRefreshOutcome =
  | "success"
  | "scope_invalid"
  | "catalog_identity_collision"
  | "partially_persisted"
  | "persistence_uncertain"
  | "temporarily_unavailable";

function safeLiftCatalogId(value: unknown) {
  const catalogId = typeof value === "string" ? value.trim() : "";
  return /^[a-zA-Z0-9._-]{1,64}$/.test(catalogId) ? catalogId : null;
}

function emitLiftProductCatalogRefreshTelemetry(args: {
  target_id: string;
  environment_id: string;
  company_id: string;
  catalog_id: unknown;
  fetched_count: number;
  persisted_count: number;
  collision_count?: number;
  outcome: LiftProductCatalogRefreshOutcome;
  duration_ms: number;
}) {
  const scopeHash = createHash("sha256")
    .update(`${args.target_id}\0${args.environment_id}\0${args.company_id}`)
    .digest("hex")
    .slice(0, 16);
  console.info(JSON.stringify({
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [{
        Namespace: "Pathfinder/LiftProductCatalog",
        Dimensions: [["Service", "Outcome"]],
        Metrics: [
          { Name: "RefreshRequest", Unit: "Count" },
          { Name: "RefreshFailure", Unit: "Count" },
          { Name: "FetchedProduct", Unit: "Count" },
          { Name: "PersistedProduct", Unit: "Count" },
          { Name: "CatalogIdentityCollision", Unit: "Count" },
          { Name: "RefreshDuration", Unit: "Milliseconds" }
        ]
      }]
    },
    event: "lift_product_catalog_refresh_complete",
    service: "pathfinder-api",
    outcome: args.outcome,
    scope_hash: scopeHash,
    catalog_id: safeLiftCatalogId(args.catalog_id),
    table_class: "lift_product_cache",
    fetched_count: args.fetched_count,
    persisted_count: args.persisted_count,
    collision_count: args.collision_count ?? 0,
    provider_write: false,
    preview_created: false,
    lift_order_submitted: false,
    wrike_write: false,
    RefreshRequest: 1,
    RefreshFailure: args.outcome === "success" ? 0 : 1,
    FetchedProduct: args.fetched_count,
    PersistedProduct: args.persisted_count,
    CatalogIdentityCollision: args.collision_count ?? 0,
    RefreshDuration: Math.max(0, args.duration_ms)
  }));
}

async function fetchLiftOrderLookup(args: {
  target: TargetConfig;
  route: OutputRoute;
  orderNumber: string;
  customerId?: string | number | null;
  externalId?: string | null;
  timeoutMs?: number;
}) {
  const environment = routeEnvironmentForTarget(args.target, args.route);
  const lookupUrl = buildLiftOrderLookupUrl(args.route.order_lookup_url, args.orderNumber, {
    customerId: args.customerId,
    externalId: args.externalId
  });

  if (!lookupUrl) {
    throw new Error("This output route does not have a valid Lift order lookup URL for the selected order number.");
  }

  const user = environment?.credentials.User ?? args.target.lift.credentials.User;
  const password = environment?.credentials.Password ?? args.target.lift.credentials.Password;
  const headers: Record<string, string> = {
    Accept: "application/json"
  };

  if (user && password && password !== "********") {
    headers.Authorization = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  }

  const response = await fetch(lookupUrl, {
    headers,
    signal: AbortSignal.timeout(args.timeoutMs ?? 15000)
  });
  const contentType = response.headers.get("content-type") ?? "";
  const body = contentType.includes("application/json") ? await response.json().catch(() => null) : await response.text();

  return {
    order_number: args.orderNumber,
    lookup_url: lookupUrl,
    http_status: response.status,
    ok: response.ok,
    payload: body,
    fetched_at: new Date().toISOString()
  };
}

function normalizeLiftAssociationOrderNumber(value: unknown) {
  const normalized = valueAsString(value).trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9_-]{3,31}$/.test(normalized) ? normalized : null;
}

async function verifyLiftOrderAssociation(args: {
  job: ProcessingJobPreview;
  target: TargetConfig;
  route: OutputRoute;
  orderNumber: string;
}) {
  const expectedCustomerId = valueAsString(args.job.submit_customer_id ?? args.job.customer_id).trim();
  const expectedExternalOrderId = valueAsString(args.job.lift_payload.order.ext_id).trim().toUpperCase();
  if (!expectedExternalOrderId) {
    throw new Error("The Pathfinder job does not have a valid Lift Ext_ID to verify.");
  }
  const lookup = await fetchLiftOrderLookup({
    target: args.target,
    route: args.route,
    orderNumber: args.orderNumber,
    customerId: expectedCustomerId,
    externalId: expectedExternalOrderId
  });
  if (!lookup.ok) {
    throw new Error(`Lift order ${args.orderNumber} could not be found (${lookup.http_status}).`);
  }
  const order = normalizeLiftOrderLookupPayload(lookup.payload);
  const normalizedResponseOrderNumber = normalizeLiftAssociationOrderNumber(order?.order_number);
  if (!order || normalizedResponseOrderNumber !== args.orderNumber) {
    throw new Error("Lift returned an order that did not match the requested order number.");
  }
  const actualExternalOrderId = valueAsString(order.external_order_id).trim().toUpperCase();
  if (!actualExternalOrderId) {
    throw new Error(`Lift order ${args.orderNumber} does not expose an Ext_ID. Verify again after Lift finishes updating the order.`);
  }
  if (actualExternalOrderId !== expectedExternalOrderId) {
    throw new Error(`Lift order ${args.orderNumber} does not match this Pathfinder job's Ext_ID.`);
  }
  const customerId = valueAsString(order.customer_id).trim();
  if (!customerId || customerId !== expectedCustomerId) {
    throw new Error(
      `Lift order ${args.orderNumber} belongs to customer ${customerId || "unknown"}, not the job's submit customer ${expectedCustomerId || "unknown"}.`
    );
  }
  if (!order.lines.length) {
    throw new Error(`Lift order ${args.orderNumber} does not expose any order lines yet. Wait for Lift processing and verify again.`);
  }

  const verification: LiftOrderAssociationVerification = {
    order_number: args.orderNumber,
    external_order_id: actualExternalOrderId,
    customer_id: customerId,
    customer_name: order.customer_name,
    order_title: order.order_title,
    contract_number: order.contract_number,
    created_by: order.created_by,
    order_status: order.status?.label ?? null,
    line_count: order.lines.length,
    fetched_at: lookup.fetched_at
  };
  const warnings: string[] = [];
  const expectedContract = valueAsString(args.job.lift_payload.order.contract_number).trim().toUpperCase();
  const actualContract = valueAsString(order.contract_number).trim().toUpperCase();
  if (expectedContract && actualContract && expectedContract !== actualContract) {
    warnings.push(`Contract differs: Pathfinder ${expectedContract}; Lift ${actualContract}.`);
  }
  if (args.job.lift_payload.lines.length !== order.lines.length) {
    warnings.push(
      `Line count differs: Pathfinder ${args.job.lift_payload.lines.length}; Lift ${order.lines.length}.`
    );
  }
  return { verification, warnings, lookup, order };
}

function normalizeOriginalArts(value: unknown) {
  if (!Array.isArray(value)) return null;
  const originals = value.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return [];
    const record = candidate as Record<string, unknown>;
    const originalArtId = valueAsString(record.ORIGINAL_ART_ID ?? record.original_art_id).trim();
    const filename = valueAsString(record.ORIGINAL_ART_FILENAME ?? record.original_art_filename)
      .replace(/[\u0000-\u001f\u007f]+/g, " ")
      .trim();
    const rawLink = valueAsString(record.ORIGINAL_ART_LINK ?? record.original_art_link).trim();
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(originalArtId) || !filename || filename.length > 180 || !rawLink) return [];
    try {
      const url = new URL(rawLink);
      if (url.protocol !== "https:" || url.username || url.password) return [];
      return [{
        original_art_id: originalArtId,
        original_art_filename: filename,
        original_art_link: url.toString()
      }];
    } catch {
      return [];
    }
  });

  return originals.filter((art, index, all) =>
    all.findIndex((candidate) => candidate.original_art_id === art.original_art_id) === index
  ).slice(0, 100);
}

export function normalizeProofReportPayload(payload: unknown) {
  const rows = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as { rowset?: unknown }).rowset)
      ? ((payload as { rowset: unknown[] }).rowset)
      : [];
  const proofGroups = new Map<string, {
    order_number: string | null;
    order_line_id: string | number | null;
    line_number: string | number | null;
    line_step_id: string | number | null;
    line_step_number: string | number | null;
    product_name: string | null;
    attachment_id: string | number | null;
    created_ts: string | null;
    creation_date: string | null;
    proof_filename: string | null;
    proof_link_low: string | null;
    proof_link_high: string | null;
    proof_approval_status: string | null;
    proof_approved_by: string | null;
    proof_approved_ts: string | null;
    proof_approved_date: string | null;
    comments: Array<{
      proof_comment: string | null;
      comment_ts: string | null;
      comment_attachment: unknown;
    }>;
    detailed_report: unknown;
    original_arts: Array<{
      original_art_id: string;
      original_art_filename: string;
      original_art_link: string;
    }> | null;
  }>();

  rows.forEach((row) => {
    if (!row || typeof row !== "object") {
      return;
    }

    const record = row as Record<string, unknown>;
    const key = [
      record.ORDER_NUMBER,
      record.ORDER_LINE_ID,
      record.ATTACHMENT_ID,
      record.PROOF_FILENAME
    ]
      .map((value) => (value == null ? "" : String(value)))
      .join("|");
    const existing = proofGroups.get(key);
    const comment = {
      proof_comment: typeof record.PROOF_COMMENT === "string" ? record.PROOF_COMMENT : null,
      comment_ts: typeof record.COMMENT_TS === "string" ? record.COMMENT_TS : null,
      comment_attachment: record.COMMENT_ATTACHMENT ?? null
    };

    if (existing) {
      if (comment.proof_comment || comment.comment_ts || comment.comment_attachment) {
        existing.comments.push(comment);
      }
      return;
    }

    proofGroups.set(key, {
      order_number: record.ORDER_NUMBER == null ? null : String(record.ORDER_NUMBER),
      order_line_id: (record.ORDER_LINE_ID as string | number | null | undefined) ?? null,
      line_number: (record.LINE_NUMBER as string | number | null | undefined) ?? null,
      line_step_id: (record.LINE_STEP_ID as string | number | null | undefined) ?? null,
      line_step_number: (record.LINE_STEP_NUMBER as string | number | null | undefined) ?? null,
      product_name: typeof record.PRODUCT_NAME === "string" ? record.PRODUCT_NAME : null,
      attachment_id: (record.ATTACHMENT_ID as string | number | null | undefined) ?? null,
      created_ts: typeof record.CREATED_TS === "string" ? record.CREATED_TS : null,
      creation_date: typeof record.CREATION_DATE === "string" ? record.CREATION_DATE : null,
      proof_filename: typeof record.PROOF_FILENAME === "string" ? record.PROOF_FILENAME : null,
      proof_link_low: typeof record.PROOF_LINK_LOW === "string" ? record.PROOF_LINK_LOW : null,
      proof_link_high: typeof record.PROOF_LINK_HIGH === "string" ? record.PROOF_LINK_HIGH : null,
      proof_approval_status: typeof record.PROOF_APPROVAL_STATUS === "string" ? record.PROOF_APPROVAL_STATUS : null,
      proof_approved_by: typeof record.PROOF_APPROVED_BY === "string" ? record.PROOF_APPROVED_BY : null,
      proof_approved_ts: typeof record.PROOF_APPROVED_TS === "string" ? record.PROOF_APPROVED_TS : null,
      proof_approved_date: typeof record.PROOF_APPROVED_DATE === "string" ? record.PROOF_APPROVED_DATE : null,
      comments: comment.proof_comment || comment.comment_ts || comment.comment_attachment ? [comment] : [],
      detailed_report: record.DETAILED_REPORT ?? null,
      original_arts: normalizeOriginalArts(record.ORIGINAL_ARTS ?? record.original_arts)
    });
  });

  return Array.from(proofGroups.values()).sort((left, right) => {
    const leftLine = Number(left.line_number ?? 0);
    const rightLine = Number(right.line_number ?? 0);
    return leftLine - rightLine;
  });
}

async function fetchLiftProofReport(args: {
  target: TargetConfig;
  route: OutputRoute;
  orderNumber: string;
  orderLineId?: string | number | null;
}) {
  const environment = routeEnvironmentForTarget(args.target, args.route);
  const proofReportUrl = buildLiftProofReportUrl(args.route.proof_report_url, args.orderNumber, args.orderLineId);

  if (!proofReportUrl) {
    throw new Error("This output route does not have a valid Lift proof report URL for the selected order number.");
  }

  const user = environment?.credentials.User ?? args.target.lift.credentials.User;
  const password = environment?.credentials.Password ?? args.target.lift.credentials.Password;
  const headers: Record<string, string> = {
    Accept: "application/json"
  };

  if (user && password && password !== "********") {
    headers.Authorization = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  }

  const response = await fetch(proofReportUrl, {
    headers,
    signal: AbortSignal.timeout(15000)
  });
  const contentType = response.headers.get("content-type") ?? "";
  const body = contentType.includes("application/json") ? await response.json().catch(() => null) : await response.text();

  return {
    order_number: args.orderNumber,
    proof_report_url: proofReportUrl,
    http_status: response.status,
    ok: response.ok,
    proofs: normalizeProofReportPayload(body),
    payload: body,
    fetched_at: new Date().toISOString()
  };
}

function packageDetailRows(payload: unknown) {
  return Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as { rowset?: unknown }).rowset)
      ? ((payload as { rowset: unknown[] }).rowset)
      : [];
}

function redactPackageDetailRecord(record: Record<string, unknown>) {
  const { NEGOTIATED_RATE: _negotiatedRate, negotiated_rate: _negotiatedRateLower, ...safeRecord } = record;
  return safeRecord;
}

function normalizeLiftTrackingNumber(value: unknown) {
  if (typeof value === "string") {
    return value.trim() || null;
  }
  if (typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value >= 0) {
    return String(value);
  }
  return null;
}

export function normalizePackageDetailsPayload(payload: unknown) {
  const rows = packageDetailRows(payload);
  const packageGroups = new Map<string, {
    header_id: string | number | null;
    order_number: string | null;
    order_line_id: string | number | null;
    shipping_id: string | number | null;
    line_number: string | number | null;
    product: string | null;
    material: string | null;
    laminate: string | null;
    height: string | number | null;
    width: string | number | null;
    quantity: string | number | null;
    box_number: string | number | null;
    package_type: string | null;
    tracking_number: string | null;
    dimensions: {
      length: string | number | null;
      width: string | number | null;
      height: string | number | null;
      weight: string | number | null;
    };
    tracker_message: string | null;
    location_name: string | null;
    ship_method: string | null;
    destination: ReturnType<typeof toCustomerSafeOrderRollupDestination>;
  }>();

  rows.forEach((row) => {
    if (!row || typeof row !== "object") {
      return;
    }

    const record = row as Record<string, unknown>;
    const key = [
      record.ORDER_NUMBER,
      record.ORDER_LINE_ID,
      record.SHIPPING_ID,
      record.BOX_NUMBER,
      record.PACKAGE_TRACKING_NUMBER
    ]
      .map((value) => (value == null ? "" : String(value)))
      .join("|");

    if (packageGroups.has(key)) {
      return;
    }

    packageGroups.set(key, {
      header_id: (record.HEADER_ID as string | number | null | undefined) ?? null,
      order_number: record.ORDER_NUMBER == null ? null : String(record.ORDER_NUMBER),
      order_line_id: (record.ORDER_LINE_ID as string | number | null | undefined) ?? null,
      shipping_id: (record.SHIPPING_ID as string | number | null | undefined) ?? null,
      line_number: (record.LINE_NUMBER as string | number | null | undefined) ?? null,
      product: typeof record.PRODUCT === "string" ? record.PRODUCT : null,
      material: typeof record.MATERIAL === "string" ? record.MATERIAL : null,
      laminate: typeof record.LAMINATE === "string" ? record.LAMINATE : null,
      height: (record.HEIGHT as string | number | null | undefined) ?? null,
      width: (record.WIDTH as string | number | null | undefined) ?? null,
      quantity: (record.QUANTITY as string | number | null | undefined) ?? null,
      box_number: (record.BOX_NUMBER as string | number | null | undefined) ?? null,
      package_type: typeof record.PACKAGE_TYPE === "string" ? record.PACKAGE_TYPE : null,
      tracking_number: normalizeLiftTrackingNumber(record.PACKAGE_TRACKING_NUMBER),
      dimensions: {
        length: (record.BOX_LENGTH as string | number | null | undefined) ?? null,
        width: (record.BOX_WIDTH as string | number | null | undefined) ?? null,
        height: (record.BOX_HEIGHT as string | number | null | undefined) ?? null,
        weight: (record.BOX_WEIGHT as string | number | null | undefined) ?? null
      },
      tracker_message: typeof record.TRACKER_MESSAGE === "string" ? record.TRACKER_MESSAGE : null,
      location_name: typeof record.LOCATION_NAME === "string" ? record.LOCATION_NAME : null,
      ship_method: typeof record.SHIP_METHOD === "string" ? record.SHIP_METHOD : null,
      destination: toCustomerSafeOrderRollupDestination({
        company: record.SHIP_TO_COMPANY ?? record.DESTINATION_COMPANY ?? record.LOCATION_NAME,
        attention_to: record.SHIP_TO_ATTENTION ?? record.ATTENTION_TO,
        address_1: record.SHIP_TO_ADDRESS_1 ?? record.SHIPPING_ADDRESS_1 ?? record.DELIVERY_ADDRESS_1,
        address_2: record.SHIP_TO_ADDRESS_2 ?? record.SHIPPING_ADDRESS_2 ?? record.DELIVERY_ADDRESS_2,
        city: record.SHIP_TO_CITY ?? record.SHIPPING_CITY ?? record.DELIVERY_CITY,
        state: record.SHIP_TO_STATE ?? record.SHIPPING_STATE ?? record.DELIVERY_STATE,
        postal_code: record.SHIP_TO_POSTAL_CODE ?? record.SHIP_TO_ZIP ?? record.SHIPPING_POSTAL_CODE ?? record.DELIVERY_POSTAL_CODE,
        country: record.SHIP_TO_COUNTRY ?? record.SHIPPING_COUNTRY ?? record.DELIVERY_COUNTRY
      })
    });
  });

  return Array.from(packageGroups.values()).sort((left, right) => {
    const leftLine = Number(left.line_number ?? 0);
    const rightLine = Number(right.line_number ?? 0);
    if (leftLine !== rightLine) {
      return leftLine - rightLine;
    }
    return Number(left.box_number ?? 0) - Number(right.box_number ?? 0);
  });
}

function redactPackageDetailsPayload(payload: unknown) {
  if (Array.isArray(payload)) {
    return payload.map((row) =>
      row && typeof row === "object" ? redactPackageDetailRecord(row as Record<string, unknown>) : row
    );
  }

  if (payload && typeof payload === "object" && Array.isArray((payload as { rowset?: unknown }).rowset)) {
    return {
      ...(payload as Record<string, unknown>),
      rowset: (payload as { rowset: unknown[] }).rowset.map((row) =>
        row && typeof row === "object" ? redactPackageDetailRecord(row as Record<string, unknown>) : row
      )
    };
  }

  return payload;
}

async function fetchLiftPackageDetails(args: {
  target: TargetConfig;
  route: OutputRoute;
  orderNumber: string;
  orderLineId?: string | number | null;
}) {
  const environment = routeEnvironmentForTarget(args.target, args.route);
  const packageDetailsUrl = buildLiftPackageDetailsUrl(args.route.package_details_url, args.orderNumber, args.orderLineId);

  if (!packageDetailsUrl) {
    throw new Error("This output route does not have a valid Lift package details URL for the selected order number.");
  }

  const user = environment?.credentials.User ?? args.target.lift.credentials.User;
  const password = environment?.credentials.Password ?? args.target.lift.credentials.Password;
  const headers: Record<string, string> = {
    Accept: "application/json"
  };

  if (user && password && password !== "********") {
    headers.Authorization = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  }

  const response = await fetch(packageDetailsUrl, {
    headers,
    signal: AbortSignal.timeout(15000)
  });
  const contentType = response.headers.get("content-type") ?? "";
  const body = contentType.includes("application/json") ? await response.json().catch(() => null) : await response.text();
  const redactedPayload = redactPackageDetailsPayload(body);

  return {
    order_number: args.orderNumber,
    package_details_url: packageDetailsUrl,
    http_status: response.status,
    ok: response.ok,
    packages: normalizePackageDetailsPayload(redactedPayload),
    payload: redactedPayload,
    redacted_fields: ["NEGOTIATED_RATE"],
    fetched_at: new Date().toISOString()
  };
}

type ShippingReportRow = {
  order_number: string | null;
  order_line_id: string | number | null;
  tracking_number: string | null;
  tracker_message: string | null;
  ship_method: string | null;
  location_name: string | null;
  destination: ReturnType<typeof toCustomerSafeOrderRollupDestination>;
};

export function normalizeShippingReportPayload(payload: unknown): ShippingReportRow[] {
  return packageDetailRows(payload).flatMap((row) => {
    if (!row || typeof row !== "object") {
      return [];
    }
    const record = row as Record<string, unknown>;
    const locationName = typeof record.LOCATION_NAME === "string" ? record.LOCATION_NAME.trim() || null : null;
    const secondaryAddress = [record.ADDRESS_LINE2, record.ADDRESS_LINE3]
      .filter((value): value is string | number => typeof value === "string" || typeof value === "number")
      .map((value) => String(value).replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join(", ") || null;

    return [{
      order_number: record.ORDER_NUMBER == null ? null : String(record.ORDER_NUMBER),
      order_line_id: (record.ORDER_LINE_ID as string | number | null | undefined) ?? null,
      tracking_number: normalizeLiftTrackingNumber(record.TRACKING_NUMBER),
      tracker_message:
        typeof record.TRACKER_MESSAGE === "string"
          ? record.TRACKER_MESSAGE.trim() || null
          : typeof record.TRACKER_SHORT_MESSAGE === "string"
            ? record.TRACKER_SHORT_MESSAGE.trim() || null
            : null,
      ship_method: typeof record.SHIP_METHOD === "string" ? record.SHIP_METHOD.trim() || null : null,
      location_name: locationName,
      destination: toCustomerSafeOrderRollupDestination({
        company: locationName,
        address_1: record.ADDRESS_LINE1,
        address_2: secondaryAddress,
        city: record.CITY,
        state: record.STATE,
        postal_code: record.ZIP
      })
    }];
  });
}

async function fetchLiftShippingReport(args: {
  target: TargetConfig;
  route: OutputRoute;
  orderNumber: string;
  orderLineId?: string | number | null;
  timeoutMs?: number;
}) {
  const environment = routeEnvironmentForTarget(args.target, args.route);
  const shippingReportUrl = buildLiftShippingReportUrl(args.route.shipping_report_url, args.orderNumber, args.orderLineId);

  if (!shippingReportUrl) {
    throw new Error("This output route does not have a valid Lift shipping report URL for the selected order number.");
  }

  const user = environment?.credentials.User ?? args.target.lift.credentials.User;
  const password = environment?.credentials.Password ?? args.target.lift.credentials.Password;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (user && password && password !== "********") {
    headers.Authorization = `Basic ${Buffer.from(`${user}:${password}`).toString("base64")}`;
  }

  const response = await fetch(shippingReportUrl, {
    headers,
    signal: AbortSignal.timeout(args.timeoutMs ?? 15000)
  });
  const contentType = response.headers.get("content-type") ?? "";
  const body = contentType.includes("application/json") ? await response.json().catch(() => null) : await response.text();

  return {
    order_number: args.orderNumber,
    shipping_report_url: shippingReportUrl,
    http_status: response.status,
    ok: response.ok,
    shipments: normalizeShippingReportPayload(body),
    fetched_at: new Date().toISOString()
  };
}

function normalizedShipmentIdentity(value: string | number | null | undefined) {
  return value == null ? null : String(value).replace(/\s+/g, "").trim().toUpperCase() || null;
}

function mergeDestinations(
  current: ReturnType<typeof toCustomerSafeOrderRollupDestination>,
  enrichment: ReturnType<typeof toCustomerSafeOrderRollupDestination>
) {
  if (!current) return enrichment;
  if (!enrichment) return current;
  return toCustomerSafeOrderRollupDestination({
    company: enrichment.company ?? current.company,
    attention_to: enrichment.attention_to ?? current.attention_to,
    address_1: enrichment.address_1 ?? current.address_1,
    address_2: enrichment.address_2 ?? current.address_2,
    city: enrichment.city ?? current.city,
    state: enrichment.state ?? current.state,
    postal_code: enrichment.postal_code ?? current.postal_code,
    country: enrichment.country ?? current.country
  });
}

export function mergeShippingReportIntoPackages(
  packages: ReturnType<typeof normalizePackageDetailsPayload>,
  shippingRows: ShippingReportRow[]
): ReturnType<typeof normalizePackageDetailsPayload> {
  const packageOrderNumbers = new Set(
    packages
      .map((pkg) => normalizedShipmentIdentity(pkg.order_number as string | null | undefined))
      .filter((value): value is string => Boolean(value))
  );
  const matchedRows = new Set<number>();
  const enrichedPackages = packages.map((pkg) => {
    const orderNumber = normalizedShipmentIdentity(pkg.order_number as string | null | undefined);
    const orderLineId = normalizedShipmentIdentity(pkg.order_line_id as string | number | null | undefined);
    const trackingNumber = normalizedShipmentIdentity(pkg.tracking_number as string | null | undefined);
    const exactIndex = !orderLineId ? -1 : shippingRows.findIndex((row) =>
      (!orderNumber || normalizedShipmentIdentity(row.order_number) === orderNumber) &&
      normalizedShipmentIdentity(row.order_line_id) === orderLineId &&
      normalizedShipmentIdentity(row.tracking_number) === trackingNumber
    );
    const fallbackIndex = exactIndex >= 0 || !orderLineId ? exactIndex : shippingRows.findIndex((row) =>
      (!orderNumber || normalizedShipmentIdentity(row.order_number) === orderNumber) &&
      normalizedShipmentIdentity(row.order_line_id) === orderLineId
    );
    const match = fallbackIndex >= 0 ? shippingRows[fallbackIndex] : null;
    if (!match) return pkg;
    matchedRows.add(fallbackIndex);
    return {
      ...pkg,
      tracking_number: pkg.tracking_number ?? match.tracking_number,
      tracker_message: pkg.tracker_message ?? match.tracker_message,
      ship_method: pkg.ship_method ?? match.ship_method,
      location_name: match.location_name ?? pkg.location_name,
      destination: mergeDestinations(
        toCustomerSafeOrderRollupDestination(pkg.destination),
        match.destination
      )
    };
  });

  const shippingOnlyPackages = shippingRows.flatMap((row, index) => {
    const rowOrderNumber = normalizedShipmentIdentity(row.order_number);
    const isWrongOrder = packageOrderNumbers.size > 0 && Boolean(rowOrderNumber) && !packageOrderNumbers.has(rowOrderNumber!);
    return matchedRows.has(index) || !row.tracking_number || isWrongOrder ? [] : [{
      header_id: null,
      order_number: row.order_number,
      order_line_id: row.order_line_id,
      shipping_id: null,
      line_number: null,
      product: null,
      material: null,
      laminate: null,
      height: null,
      width: null,
      quantity: null,
      tracking_number: row.tracking_number,
      tracker_message: row.tracker_message,
      ship_method: row.ship_method,
      location_name: row.location_name,
      box_number: null,
      package_type: null,
      dimensions: { length: null, width: null, height: null, weight: null },
      destination: row.destination
    }];
  });

  return [...enrichedPackages, ...shippingOnlyPackages];
}

async function getJobLiftContext(customer: LiftCustomer, jobId: string) {
  const job = await getJob(customer, jobId);

  if (!job) {
    return {
      errorStatus: 404,
      error: "Preview job not found."
    } as const;
  }

  const workspace = await getOrCreateWorkspace(customer);
  const route = workspace.output_routes.find((candidate) => candidate.output_route_id === job.output_route_id);
  const target = route ? ((await getTarget(route.target_id, false)) as TargetConfig | null) : null;
  const attempts = await listSubmitAttemptsForJob(customer, jobId);
  const orderNumber =
    job.target_order_number ??
    attempts.find((attempt) => attempt.response.lift_order_id)?.response.lift_order_id ??
    null;

  if (!route || !target) {
    return {
      errorStatus: 409,
      error: "Job output route or target could not be found."
    } as const;
  }

  if (!orderNumber) {
    return {
      errorStatus: 409,
      error: "No Lift order number is available for this job yet."
    } as const;
  }

  return {
    job,
    workspace,
    route,
    target,
    attempts,
    orderNumber
  };
}

export function buildOrderSnapshot(args: {
  customer: LiftCustomer;
  job: ProcessingJobPreview;
  route: OutputRoute;
  target: TargetConfig;
  attempts: SubmitAttempt[];
  orderNumber: string;
  orderLookup: Awaited<ReturnType<typeof fetchLiftOrderLookup>> | null;
  proofReport: Awaited<ReturnType<typeof fetchLiftProofReport>> | null;
  proofOrder?: ProofOrder | null;
  freshProofSummary?: import("@pathfinder/order-rollup").OrderRollupProofSummary | null;
  packageDetails: Awaited<ReturnType<typeof fetchLiftPackageDetails>> | null;
  shippingReport?: Awaited<ReturnType<typeof fetchLiftShippingReport>> | null;
  sourceStatus?: Partial<Record<OrderRollupDataSource, OrderRollupSourceStatus>>;
  issues: OrderRollupIssue[];
}) {
  const refreshedAt = new Date().toISOString();
  const proofProjection = args.proofOrder ? toOrderRollupProofProjection(args.proofOrder) : null;
  const proofs = proofProjection?.proofs ?? args.proofReport?.proofs ?? [];
  const packages = mergeShippingReportIntoPackages(
    args.packageDetails?.packages ?? [],
    args.shippingReport?.shipments ?? []
  );
  const liveOrder = normalizeLiftOrderLookupPayload(args.orderLookup?.payload ?? null);
  const orderMissingFromSuccessfulLookup = args.orderLookup?.ok === true
    && isExplicitLiftOrderAbsence(args.orderLookup.payload);
  const submittedHeader = args.job.lift_payload.order;
  const resolvedHeader = {
    ...submittedHeader,
    po_number: liveOrder?.po_number ?? submittedHeader.po_number ?? null,
    contract_number: liveOrder?.contract_number ?? submittedHeader.contract_number ?? null,
    order_title: liveOrder?.order_title ?? submittedHeader.order_title ?? null,
    requested_ship_date: liveOrder?.requested_ship_date ?? submittedHeader.requested_ship_date ?? null,
    due_date: liveOrder?.due_date ?? submittedHeader.due_date ?? null,
    actual_ship_date: liveOrder?.actual_ship_date ?? null,
    shipping: liveOrder?.shipping ?? submittedHeader.shipping ?? null,
    field_sources: {
      po_number: liveOrder?.po_number ? "lift" : "submitted",
      contract_number: liveOrder?.contract_number ? "lift" : "submitted",
      order_title: liveOrder?.order_title ? "lift" : "submitted",
      requested_ship_date: liveOrder?.requested_ship_date ? "lift" : "submitted",
      due_date: liveOrder?.due_date ? "lift" : "submitted",
      actual_ship_date: "lift",
      shipping: liveOrder?.shipping ? "lift" : "submitted"
    } as const
  };
  const submittedLinesByNumber = new Map(
    args.job.lift_payload.lines.map((line, index) => [line.line_number ?? index + 1, line])
  );
  type LineContext = {
    index: number;
    line: ProcessingJobPreview["lift_payload"]["lines"][number] | null;
    liveLine: NormalizedLiftOrderLine | null;
    line_number: number;
    order_line_id: string | number | null;
  };
  const lineContexts: LineContext[] = liveOrder
    ? liveOrder.lines.map((liveLine, index) => ({
        index,
        line: submittedLinesByNumber.get(liveLine.line_number) ?? null,
        liveLine,
        line_number: liveLine.line_number,
        order_line_id: liveLine.order_line_id
      }))
    : args.job.lift_payload.lines.map((line, index) => ({
        index,
        line,
        liveLine: null,
        line_number: line.line_number ?? index + 1,
        order_line_id: null
      }));
  const proofNeedsReview = (proof: (typeof proofs)[number]) => {
    const approvalStatus = proof.proof_approval_status?.trim().toLowerCase();
    const proofState = "proof_state" in proof ? proof.proof_state : null;
    return approvalStatus === "pending"
      || approvalStatus === "awaiting approval"
      || proofState === "pending";
  };
  const effectiveProofs = new Map<(typeof proofs)[number], (typeof proofs)[number]>();
  const lines = lineContexts.map(({ index, line, liveLine, line_number }) => {
    const reportedLineProofs = proofs.filter((proof) => matchLiftLineRecord(lineContexts, proof)?.line.index === index);
    const linePackages = packages.filter((pkg) => matchLiftLineRecord(lineContexts, pkg)?.line.index === index);
    const proofWithLineStep = args.proofReport?.ok === true
      ? reportedLineProofs.find((proof) => "line_step_number" in proof && proof.line_step_number != null)
      : null;
    const proofReportStepNumber = proofWithLineStep && "line_step_number" in proofWithLineStep
      ? proofWithLineStep.line_step_number
      : null;
    const authoritativeStepNumber = args.orderLookup?.ok === true && liveLine
      ? liveLine.step?.step_number
      : proofReportStepNumber;
    const proofDisposition = liftLineProofApprovalDisposition(authoritativeStepNumber);
    const lineProofs = reportedLineProofs.map((proof) => {
      const proofState = "proof_state" in proof ? proof.proof_state : null;
      const approvalStatus = proof.proof_approval_status ?? "";
      const isRevision = proofState === "revised"
        || /REVIS|REJECT|REGENERAT|CHANGE.*REQUEST/i.test(approvalStatus);
      const hasPendingProofStatus = proofNeedsReview(proof);
      if (
        !proofDisposition ||
        isRevision ||
        (proofDisposition === "waiting" && hasPendingProofStatus)
      ) {
        effectiveProofs.set(proof, proof);
        return proof;
      }
      const hasUsableProof = Boolean(proof.proof_link_low || proof.proof_link_high);
      const effectiveState = proofDisposition === "approved"
        ? "approved" as const
        : proofDisposition === "pending" && hasUsableProof
          ? "pending" as const
          : proofDisposition === "pending"
            ? "error" as const
            : "waiting" as const;
      const effectiveProof = {
        ...proof,
        proof_approval_status: effectiveState === "approved"
          ? "Approved"
          : effectiveState === "pending"
            ? "Pending"
            : effectiveState === "waiting"
              ? "Waiting for proof"
              : proof.proof_approval_status,
        proof_state: effectiveState
      };
      effectiveProofs.set(proof, effectiveProof);
      return effectiveProof;
    });
    const latestProof = lineProofs[0];
    const latestProofState = latestProof && "proof_state" in latestProof ? latestProof.proof_state : null;
    const cancelled = orderMissingFromSuccessfulLookup
      || (args.orderLookup?.ok === true && liveLine?.cancelled === true)
      || (args.proofReport?.ok === true && reportedLineProofs.some((proof) => isLiftCancelledLine({
        LINE_STEP_ID: "line_step_id" in proof ? proof.line_step_id : null,
        LINE_STEP_NUMBER: "line_step_number" in proof ? proof.line_step_number : undefined
      })));
    return {
      line_number,
      order_line_id: liveLine?.order_line_id ?? lineProofs[0]?.order_line_id ?? linePackages[0]?.order_line_id ?? null,
      product_name: liveLine?.product_name ?? line?.product_name ?? null,
      description: line?.description ?? liveLine?.product_name ?? null,
      quantity: liveLine?.quantity ?? line?.quantity ?? 0,
      unit_number: liveLine?.unit_number ?? line?.unit_number ?? null,
      product_id: line?.product_id ?? null,
      material:
        liveLine?.material ??
        (line?.production?.material == null ? null : String(line.production.material)),
      final_height: liveLine?.final_height ?? line?.dimensions.final_height ?? null,
      final_width: liveLine?.final_width ?? line?.dimensions.final_width ?? null,
      step: cancelled ? null : liveLine?.step ?? null,
      cancelled,
      proof_count: lineProofs.length,
      proof_review_required: !cancelled && lineProofs.some(proofNeedsReview),
      package_count: linePackages.length,
      latest_proof_status: latestProof?.proof_approval_status ?? latestProofState ?? null,
      latest_tracking_message: linePackages[0]?.tracker_message ?? null,
      proofs: lineProofs,
      packages: linePackages
    };
  });
  const orderCancelled = orderMissingFromSuccessfulLookup
    || (lines.length > 0 && lines.every((line) => line.cancelled));
  const cancellationSource = orderMissingFromSuccessfulLookup ? "orders_report" as const : "order_lines" as const;
  const orderStatus = orderCancelled
    ? {
        label: "Canceled",
        code: "CANCELED",
        color: "grey" as const,
        step: null
      }
    : liveOrder?.status ?? null;
  const projectedProofs = proofs.map((proof) => effectiveProofs.get(proof) ?? proof);
  const proofSummary = args.freshProofSummary !== undefined ? args.freshProofSummary : (proofProjection?.summary
    ? (() => {
        const summary = { ...proofProjection.summary };
        const bucket = (state: unknown) => {
          if (state === "pending") return "pending" as const;
          if (state === "revised") return "regenerating" as const;
          if (state === "waiting") return "waiting" as const;
          if (state === "approved" || state === "reference") return "reviewed" as const;
          return null;
        };
        proofs.forEach((proof, index) => {
          const originalBucket = bucket("proof_state" in proof ? proof.proof_state : null);
          const effective = projectedProofs[index];
          const effectiveBucket = bucket(effective && "proof_state" in effective ? effective.proof_state : null);
          if (!originalBucket || !effectiveBucket || originalBucket === effectiveBucket) return;
          summary[originalBucket] = Math.max(0, summary[originalBucket] - 1);
          summary[effectiveBucket] = Math.min(summary.total, summary[effectiveBucket] + 1);
        });
        summary.review_required = summary.pending > 0;
        return summary;
      })()
    : null);

  return {
    snapshot_id: `snapshot-${args.job.job_id}`,
    order_number: args.orderNumber,
    source_order_id: args.job.lift_payload.order.ext_id,
    customer: {
      source_customer_id: args.job.source_customer_id,
      source_customer_name: args.job.source_customer_name,
      submit_customer_id: args.job.submit_customer_id,
      submit_customer_name: args.job.submit_customer_name
    },
    job: {
      job_id: args.job.job_id,
      state: args.job.state,
      import_method_name: args.job.import_method_name,
      source_file_name: args.job.source_file_name,
      created_at: args.job.created_at,
      updated_at: args.job.updated_at,
      ...(args.job.order_confirmed_at ? { order_confirmed_at: args.job.order_confirmed_at } : {})
    },
    route: {
      output_route_id: args.route.output_route_id,
      name: args.route.name,
      target: args.target.name,
      environment_id: args.route.environment_id,
      template: args.route.output_template
    },
    header: resolvedHeader,
    live_order: liveOrder,
    order_status: orderStatus,
    lifecycle: {
      state: orderCancelled ? "cancelled" as const : "active" as const,
      cancellation_source: orderCancelled ? cancellationSource : null,
      observed_at: orderCancelled ? args.orderLookup?.fetched_at ?? refreshedAt : null
    },
    proof_summary: proofSummary,
    shipment_summary: buildOrderRollupShipmentSummary(lines, resolvedHeader.shipping),
    lines,
    proofs: projectedProofs,
    packages,
    submit_history: args.attempts,
    lookups: {
      order: args.orderLookup
        ? {
            ok: args.orderLookup.ok,
            http_status: args.orderLookup.http_status,
            fetched_at: args.orderLookup.fetched_at,
            payload: args.orderLookup.payload
          }
        : null,
      proofs: args.proofReport
        ? {
            ok: args.proofReport.ok,
            http_status: args.proofReport.http_status,
            fetched_at: args.proofReport.fetched_at
          }
        : null,
      packages: args.packageDetails
        ? {
            ok: args.packageDetails.ok,
            http_status: args.packageDetails.http_status,
            fetched_at: args.packageDetails.fetched_at,
            redacted_fields: args.packageDetails.redacted_fields
          }
        : null,
      shipping: args.shippingReport
        ? {
            ok: args.shippingReport.ok,
            http_status: args.shippingReport.http_status,
            fetched_at: args.shippingReport.fetched_at
          }
        : null
    },
    visibility_policy: {
      audience: "internal",
      redacted_fields: ["NEGOTIATED_RATE"],
      public_status_ready: false
    },
    source_status: args.sourceStatus,
    issues: args.issues,
    refreshed_at: refreshedAt
  };
}

type InternalOrderSnapshot = ReturnType<typeof buildOrderSnapshot>;
type JobLiftContext = Awaited<ReturnType<typeof getJobLiftContext>>;
type JobLiftContextSuccess = Extract<JobLiftContext, { job: ProcessingJobPreview }>;
type JobLiftContextError = { error: string; errorStatus?: number };
type InternalOrderSnapshotResult =
  | { snapshot: InternalOrderSnapshot; context: JobLiftContextSuccess }
  | JobLiftContextError;

type ObservedStatusRead<T> = {
  status: "fulfilled";
  value: T | null;
  source_status: OrderRollupSourceStatus;
  duration_ms: number;
  http_status: number | null;
} | {
  status: "rejected";
  reason: unknown;
  source_status: OrderRollupSourceStatus;
  duration_ms: number;
  http_status: null;
};

function statusReadFailureOutcome(reason: unknown): PublicStatusSourceOutcome {
  if (reason && typeof reason === "object") {
    const name = "name" in reason ? String(reason.name) : "";
    if (name === "AbortError" || name === "TimeoutError") return "timeout";
  }
  return "rejected";
}

async function observeStatusRead<T extends { ok: boolean; http_status: number; fetched_at: string }>(args: {
  source: OrderRollupDataSource;
  read: (() => Promise<T>) | null;
  skipped_outcome?: "success" | "not_configured";
}): Promise<ObservedStatusRead<T>> {
  const startedAt = Date.now();
  if (!args.read) {
    const checkedAt = new Date(startedAt).toISOString();
    const outcome = args.skipped_outcome ?? "not_configured";
    return {
      status: "fulfilled",
      value: null,
      source_status: buildPublicStatusSourceStatus({ source: args.source, outcome, checked_at: checkedAt }),
      duration_ms: 0,
      http_status: null
    };
  }
  try {
    const value = await args.read();
    const checkedAt = value.fetched_at || new Date().toISOString();
    const outcome = value.ok ? "success" : "non_2xx";
    return {
      status: "fulfilled",
      value,
      source_status: buildPublicStatusSourceStatus({ source: args.source, outcome, checked_at: checkedAt }),
      duration_ms: Math.max(0, Date.now() - startedAt),
      http_status: value.http_status
    };
  } catch (reason) {
    const checkedAt = new Date().toISOString();
    const outcome = statusReadFailureOutcome(reason);
    return {
      status: "rejected",
      reason,
      source_status: buildPublicStatusSourceStatus({ source: args.source, outcome, checked_at: checkedAt }),
      duration_ms: Math.max(0, Date.now() - startedAt),
      http_status: null
    };
  }
}

function emitStatusReadTelemetry(args: {
  correlation_id: string;
  operation: "public_status_refresh" | "internal_order_lookup";
  customer_id: string;
  job_id: string;
  order_number: string;
  read: {
    source_status: OrderRollupSourceStatus;
    duration_ms: number;
    http_status: number | null;
  };
}) {
  const status = args.read.source_status;
  console.info(JSON.stringify({
    _aws: {
      Timestamp: Date.parse(status.checked_at) || Date.now(),
      CloudWatchMetrics: [{
        Namespace: "Pathfinder/OrderStatus",
        Dimensions: [["Service", "Operation", "Source", "Outcome"]],
        Metrics: [
          { Name: "SourceRead", Unit: "Count" },
          { Name: "SourceReadDuration", Unit: "Milliseconds" },
          { Name: "SourceReadTimeout", Unit: "Count" }
        ]
      }]
    },
    event: "order_status_source_read",
    service: "pathfinder-api",
    operation: args.operation,
    correlation_id: args.correlation_id,
    customer_id_hash: createHash("sha256").update(args.customer_id).digest("hex").slice(0, 16),
    job_id_hash: createHash("sha256").update(args.job_id).digest("hex").slice(0, 16),
    order_number_hash: createHash("sha256").update(args.order_number).digest("hex").slice(0, 16),
    source: status.source,
    outcome: status.reason_code,
    reason_code: status.reason_code,
    severity: status.severity,
    impact: status.impact,
    checked_at: status.checked_at,
    duration_ms: args.read.duration_ms,
    http_status: args.read.http_status,
    SourceRead: 1,
    SourceReadDuration: args.read.duration_ms,
    SourceReadTimeout: status.reason_code === "timeout" ? 1 : 0
  }));
}

async function buildInternalOrderSnapshotForJob(
  customer: LiftCustomer,
  jobId: string,
  options: {
    preferFreshProofReport?: boolean;
    telemetryContext?: "public_status_refresh" | "internal_order_lookup";
  } = {}
): Promise<InternalOrderSnapshotResult> {
  const context = await getJobLiftContext(customer, jobId);

  if (context.error) {
    return {
      error: context.error,
      errorStatus: context.errorStatus
    };
  }

  const issues: OrderRollupIssue[] = [];
  const proofStorageEnabled = getProofRuntimeConfig().storage_driver !== "disabled";
  let proofOrder: ProofOrder | null = null;

  if (proofStorageEnabled) {
    try {
      proofOrder = await getProofOrder(context.orderNumber);
    } catch {
      issues.push({
        source: "proof_cache",
        severity: "warning",
        message: "The normalized Vornan Proof cache could not be read; the read-only Lift report fallback was used."
      });
    }
  }

  const [orderLookupResult, proofReportResult, packageDetailsResult, shippingReportResult] = await Promise.all([
    observeStatusRead({
      source: "order",
      read: context.route.order_lookup_url
        ? () => fetchLiftOrderLookup({
          target: context.target,
          route: context.route,
          orderNumber: context.orderNumber
        })
        : null
    }),
    observeStatusRead({
      source: "proofs",
      read: (!proofOrder || options.preferFreshProofReport) && context.route.proof_report_url
        ? () => fetchLiftProofReport({
          target: context.target,
          route: context.route,
          orderNumber: context.orderNumber
        })
        : null,
      skipped_outcome: proofOrder && !options.preferFreshProofReport ? "success" : "not_configured"
    }),
    observeStatusRead({
      source: "packages",
      read: context.route.package_details_url
        ? () => fetchLiftPackageDetails({
          target: context.target,
          route: context.route,
          orderNumber: context.orderNumber
        })
        : null
    }),
    observeStatusRead({
      source: "shipping",
      read: context.route.shipping_report_url
        ? () => fetchLiftShippingReport({
          target: context.target,
          route: context.route,
          orderNumber: context.orderNumber,
          ...(options.telemetryContext === "public_status_refresh" ? { timeoutMs: 5000 } : {})
        })
        : null
    })
  ]);

  const refreshCorrelationId = randomBytes(12).toString("hex");
  for (const read of [orderLookupResult, proofReportResult, packageDetailsResult, shippingReportResult]) {
    emitStatusReadTelemetry({
      correlation_id: refreshCorrelationId,
      operation: options.telemetryContext ?? "internal_order_lookup",
      customer_id: customer.lift_customer_id,
      job_id: jobId,
      order_number: context.orderNumber,
      read
    });
  }

  if (!context.route.order_lookup_url) {
    issues.push({
      source: "order_lookup",
      severity: "warning",
      message: "Output route has no Lift order lookup URL configured."
    });
  }
  if (!proofOrder && !context.route.proof_report_url) {
    issues.push({
      source: "proof_report",
      severity: "warning",
      message: "Output route has no Lift proof report URL configured."
    });
  }
  if (!context.route.package_details_url) {
    issues.push({
      source: "package_details",
      severity: "warning",
      message: "Output route has no Lift package details URL configured."
    });
  }
  if (!context.route.shipping_report_url) {
    issues.push({
      source: "shipping_report",
      severity: "warning",
      message: "Output route has no Lift shipping report URL configured. Recipient and address details may be incomplete."
    });
  }

  const orderLookup =
    orderLookupResult.status === "fulfilled"
      ? orderLookupResult.value
      : (issues.push({
          source: "order_lookup",
          severity: "error",
          message: "The Lift order lookup did not complete. See the structured source-read telemetry for the reason."
        }),
        null);
  const proofReport =
    proofReportResult.status === "fulfilled"
      ? proofReportResult.value
      : (issues.push({
          source: "proof_report",
          severity: "error",
          message: "The Lift proof lookup did not complete. See the structured source-read telemetry for the reason."
        }),
        null);
  const proofOrderForSnapshot = options.preferFreshProofReport && proofReport?.ok ? null : proofOrder;
  const packageDetails =
    packageDetailsResult.status === "fulfilled"
      ? packageDetailsResult.value
      : (issues.push({
          source: "package_details",
          severity: "error",
          message: "The Lift package lookup did not complete. See the structured source-read telemetry for the reason."
        }),
        null);
  const shippingReport =
    shippingReportResult.status === "fulfilled"
      ? shippingReportResult.value
      : (issues.push({
          source: "shipping_report",
          severity: "warning",
          message: "The Lift shipping lookup did not complete. See the structured source-read telemetry for the reason."
        }),
        null);
  if (orderLookup && !orderLookup.ok) {
    issues.push({
      source: "order_lookup",
      severity: "error",
      message: "Lift did not return a current order update. The last confirmed status remains visible."
    });
  }
  if (proofReport && !proofReport.ok) {
    issues.push({
      source: "proof_report",
      severity: "error",
      message: "Lift did not return current proof details. The last confirmed proof status remains visible."
    });
  }
  if (packageDetails && !packageDetails.ok) {
    issues.push({
      source: "package_details",
      severity: "error",
      message: "Lift did not return current shipment details. The last confirmed shipment status remains visible."
    });
  }
  if (shippingReport && !shippingReport.ok) {
    issues.push({
      source: "shipping_report",
      severity: "warning",
      message: "Lift did not return current recipient or address details. Existing shipment data remains visible."
    });
  }
  return {
    snapshot: buildOrderSnapshot({
      customer,
      job: context.job,
      route: context.route,
      target: context.target,
      attempts: context.attempts,
      orderNumber: context.orderNumber,
      orderLookup,
      proofReport,
      proofOrder: proofOrderForSnapshot,
      freshProofSummary: options.preferFreshProofReport ? freshStatusProofSummary({
        orderNumber: context.orderNumber, cached: proofOrder,
        orderPayload: orderLookup?.payload, proofPayload: proofReport?.payload,
        orderOk: orderLookup?.ok === true, proofOk: proofReport?.ok === true,
        orderFetchedAt: orderLookup?.fetched_at, proofFetchedAt: proofReport?.fetched_at,
        now: new Date().toISOString()
      }) : undefined,
      packageDetails,
      shippingReport,
      sourceStatus: {
        order: orderLookupResult.source_status,
        proofs: proofReportResult.source_status,
        packages: packageDetailsResult.source_status,
        shipping: shippingReportResult.source_status
      },
      issues
    }),
    context
  };
}

export function applyPublicProofVisibility(
  snapshot: PublicOrderStatusSnapshot,
  proofVisibility: StatusProofVisibility,
  options: { include_transient_proof_assets?: boolean; verified_handoff_customer_id?: string; proof_workspace?: PathfinderCustomerWorkspace; proof_customer_id?: string } = {}
): PublicOrderStatusSnapshot {
  const showProofStatus = proofVisibility !== "off";
  const orderCancelled = snapshot.lifecycle?.state === "cancelled";
  const includeTransientProofAssets = showProofStatus && options.include_transient_proof_assets === true;
  const lines = snapshot.lines.map((line) => ({
    ...line,
    proof_review_required: orderCancelled || line.cancelled ? false : line.proof_review_required,
    proof_count: showProofStatus ? line.proof_count : 0,
    latest_proof_status: showProofStatus ? line.latest_proof_status : null,
    proofs: showProofStatus
      ? line.proofs.map((proof) => includeTransientProofAssets
        ? toCustomerSafeOrderRollupProof(proof)
        : ({
            ...proof,
            proof_link_low: null,
            proof_link_high: null,
            preview_kind: "unavailable" as const
          }))
      : []
  }));

  return {
    ...snapshot,
    issues: customerSafeIssuesFromSourceStatus(snapshot.source_status),
    proof_visibility: proofVisibility,
    proofing_enabled: statusProofingEnabled(snapshot, options.proof_workspace, options.proof_customer_id),
    proof_summary: showProofStatus && snapshot.proof_summary
      ? {
          ...snapshot.proof_summary,
          review_required: orderCancelled ? false : snapshot.proof_summary.review_required,
          access_mode: orderCancelled ? "status_only" : proofVisibility,
          review_url: statusHandoffUrl({
            enabled: process.env.PATHFINDER_PROOF_STATUS_HANDOFF_LTL_DEMO === "true",
            customerId: options.verified_handoff_customer_id ?? "",
            orderNumber: snapshot.order_number, pending: snapshot.proof_summary.pending,
            reviewRequired: snapshot.proof_summary.review_required,
            healthy: snapshot.proof_summary.health === "active", cancelled: orderCancelled,
            visibility: proofVisibility
          })
        }
      : null,
    lines,
    lookups: {
      ...snapshot.lookups,
      proofs: showProofStatus ? snapshot.lookups.proofs : null
    },
    visibility_policy: {
      ...snapshot.visibility_policy,
      proof_visibility: proofVisibility,
      redacted_fields: Array.from(new Set([
        ...snapshot.visibility_policy.redacted_fields,
        ...(includeTransientProofAssets ? [] : ["direct Lift proof URLs"])
      ]))
    }
  };
}

export function publicOrderStatusSnapshotFromInternal(
  snapshot: InternalOrderSnapshot,
  proofVisibility: StatusProofVisibility = "status_only",
  options: { include_transient_proof_assets?: boolean } = {}
): PublicOrderStatusSnapshot {
  const publicLines = snapshot.lines.map((line) => ({
    ...line,
    proofs: line.proofs.map(toCustomerSafeOrderRollupProof),
    packages: line.packages.map(toCustomerSafeOrderRollupPackage)
  }));
  const publicSnapshot: PublicOrderStatusSnapshot = {
    snapshot_id: snapshot.snapshot_id,
    order_key: `${snapshot.customer.submit_customer_name}:${snapshot.order_number}:${snapshot.job.job_id}`,
    order_number: snapshot.order_number,
    source_order_id: snapshot.source_order_id,
    customer: {
      source_customer_name: snapshot.customer.source_customer_name,
      submit_customer_name: snapshot.customer.submit_customer_name
    },
    job: snapshot.job,
    route: {
      name: snapshot.route.name,
      target: snapshot.route.target,
      template: snapshot.route.template
    },
    header: {
      ext_id: snapshot.header.ext_id,
      po_number: snapshot.header.po_number ?? null,
      contract_number: snapshot.header.contract_number ?? null,
      order_title: snapshot.header.order_title ?? null,
      requested_ship_date: snapshot.header.requested_ship_date ?? null,
      due_date: snapshot.header.due_date ?? null,
      actual_ship_date: snapshot.header.actual_ship_date ?? null,
      shipping: toCustomerSafeOrderRollupDestination(snapshot.header.shipping),
      field_sources: snapshot.header.field_sources
    },
    live_order: snapshot.live_order,
    order_status: snapshot.order_status,
    lifecycle: snapshot.lifecycle,
    proof_summary: snapshot.proof_summary,
    proof_visibility: proofVisibility,
    shipment_summary: buildOrderRollupShipmentSummary(publicLines, snapshot.header.shipping),
    lines: publicLines,
    lookups: {
      order: snapshot.lookups.order
        ? {
            ok: snapshot.lookups.order.ok,
            http_status: snapshot.lookups.order.http_status,
            fetched_at: snapshot.lookups.order.fetched_at
          }
        : null,
      proofs: snapshot.lookups.proofs,
      packages: snapshot.lookups.packages,
      shipping: snapshot.lookups.shipping
    },
    source_status: snapshot.source_status,
    issues: customerSafeIssuesFromSourceStatus(snapshot.source_status),
    visibility_policy: {
      audience: "public_status",
      redacted_fields: [
        "NEGOTIATED_RATE",
        "package dimensions and weight",
        "internal shipment identifiers",
        "submit_history",
        "raw Lift lookup payloads"
      ],
      token_required: true,
      proof_visibility: proofVisibility
    },
    refreshed_at: snapshot.refreshed_at
  };
  return applyPublicProofVisibility(publicSnapshot, proofVisibility, options);
}

const orderSnapshotRefreshMinMs = Math.max(
  1_000,
  Number(process.env.PATHFINDER_ORDER_SNAPSHOT_REFRESH_MIN_MS ?? 15_000) || 15_000
);
const orderSnapshotResponseCache = new BoundedSnapshotCache<InternalOrderSnapshot>(orderSnapshotRefreshMinMs);
const orderSnapshotRefreshes = new CoalescedRefreshes<Awaited<ReturnType<typeof buildInternalOrderSnapshotForJob>>>();

async function loadBoundedInternalOrderSnapshot(
  customer: LiftCustomer,
  jobId: string,
  options: {
    preferFreshProofReport?: boolean;
    telemetryContext?: "public_status_refresh" | "internal_order_lookup";
  } = {}
) {
  const cacheKey = `${options.preferFreshProofReport ? "live" : "cached"}:${customer.lift_customer_id}:${jobId}`;
  const cached = orderSnapshotResponseCache.getRecent(cacheKey);

  if (cached) {
    return {
      snapshot: cached.snapshot,
      refresh: {
        source: "recent_snapshot" as const,
        checked_at: cached.checked_at,
        next_refresh_at: cached.next_refresh_at
      }
    };
  }

  const result = await orderSnapshotRefreshes.run(cacheKey, () =>
    buildInternalOrderSnapshotForJob(customer, jobId, options)
  );
  if ("error" in result) {
    return result;
  }

  const cachedAt = Date.now();
  const refreshWindow = orderSnapshotResponseCache.set(cacheKey, result.snapshot, cachedAt);

  return {
    snapshot: result.snapshot,
    refresh: {
      source: "lift" as const,
      checked_at: refreshWindow.checked_at,
      next_refresh_at: refreshWindow.next_refresh_at
    }
  };
}

const publicStatusPollAfterSeconds = 60;
const publicProofAssetReportCache = new StatusProofReportCache<Awaited<ReturnType<typeof fetchLiftProofReport>>>();

function emitPublicStatusRefreshTelemetry(args: {
  binding: { order_key: string; customer_id: string; job_id: string; order_number: string };
  snapshot: PublicOrderStatusSnapshot;
  status: PublicStatusRefreshState;
  refresh_source: "lift" | "recent_snapshot" | "retained_snapshot";
  checked_at: string;
}) {
  const sourceStatuses = Object.values(args.snapshot.source_status ?? {}).filter(
    (status): status is OrderRollupSourceStatus => status != null
  );
  const staleSources = sourceStatuses.filter((status) => status.availability !== "available");
  console.info(JSON.stringify({
    _aws: {
      Timestamp: Date.parse(args.checked_at) || Date.now(),
      CloudWatchMetrics: [{
        Namespace: "Pathfinder/OrderStatus",
        Dimensions: [["Service", "Operation", "RefreshStatus"]],
        Metrics: [
          { Name: "RefreshRequest", Unit: "Count" },
          { Name: "RetainedSourceCount", Unit: "Count" },
          { Name: "CanceledOrder", Unit: "Count" }
        ]
      }]
    },
    event: "public_status_refresh_complete",
    service: "pathfinder-api",
    operation: "public_status_refresh",
    refresh_status: args.status,
    refresh_source: args.refresh_source,
    correlation_id: randomBytes(12).toString("hex"),
    order_key_hash: createHash("sha256").update(args.binding.order_key).digest("hex").slice(0, 16),
    customer_id_hash: createHash("sha256").update(args.binding.customer_id).digest("hex").slice(0, 16),
    job_id_hash: createHash("sha256").update(args.binding.job_id).digest("hex").slice(0, 16),
    checked_at: args.checked_at,
    order_lifecycle_state: args.snapshot.lifecycle?.state ?? "active",
    cancellation_source: args.snapshot.lifecycle?.cancellation_source ?? null,
    source_outcomes: sourceStatuses.map((sourceStatus) => ({
      source: sourceStatus.source,
      availability: sourceStatus.availability,
      reason_code: sourceStatus.reason_code,
      impact: sourceStatus.impact,
      checked_at: sourceStatus.checked_at,
      last_success_at: sourceStatus.last_success_at
    })),
    RefreshRequest: 1,
    RetainedSourceCount: staleSources.length,
    CanceledOrder: args.snapshot.lifecycle?.state === "cancelled" ? 1 : 0
  }));
}

async function refreshPublicStatusOrder(binding: {
  order_key: string;
  customer_id: string;
  job_id: string;
  order_number: string;
}) {
  const previous = await getPublicOrderStatusSnapshot(binding.order_key);

  try {
    const customer = await findLiftCustomer(binding.customer_id);
    const workspace = await getOrCreateWorkspace(customer);
    const result = await loadBoundedInternalOrderSnapshot(customer, binding.job_id, {
      preferFreshProofReport: true,
      telemetryContext: "public_status_refresh"
    });

    if ("error" in result) {
      if (!previous) return null;
      const checkedAt = new Date().toISOString();
      const snapshot = applyPublicProofVisibility(previous, workspace.status_access_policy.proof_visibility, {
        proof_workspace: workspace, proof_customer_id: binding.customer_id
      });
      emitPublicStatusRefreshTelemetry({
        binding,
        snapshot,
        status: "degraded",
        refresh_source: "retained_snapshot",
        checked_at: checkedAt
      });
      return { snapshot, status: "degraded" as PublicStatusRefreshState, checked_at: checkedAt };
    }

    const projected = publicOrderStatusSnapshotFromInternal(result.snapshot, "status_only", {
      include_transient_proof_assets: true
    });
    const merged = applyPublicProofVisibility(
      mergePublicStatusRefresh(previous, projected, {
        order: result.snapshot.lookups.order?.ok === true,
        proofs: result.snapshot.lookups.proofs?.ok === true,
        packages: result.snapshot.lookups.packages?.ok === true,
        shipping: result.snapshot.lookups.shipping?.ok === true
      }),
      workspace.status_access_policy.proof_visibility,
      { include_transient_proof_assets: true, proof_workspace: workspace, proof_customer_id: binding.customer_id }
    );
    const durableSnapshot = applyPublicProofVisibility(merged, workspace.status_access_policy.proof_visibility, {
      proof_workspace: workspace, proof_customer_id: binding.customer_id
    });
    if (previous?.refreshed_at !== durableSnapshot.refreshed_at) {
      await persistPublicOrderStatusSnapshot(durableSnapshot);
    }

    const status = result.snapshot.source_status?.order?.availability !== "available"
      ? "degraded" as PublicStatusRefreshState
      : "live" as PublicStatusRefreshState;
    emitPublicStatusRefreshTelemetry({
      binding,
      snapshot: durableSnapshot,
      status,
      refresh_source: result.refresh.source,
      checked_at: result.refresh.checked_at
    });

    return {
      snapshot: merged,
      status,
      checked_at: result.refresh.checked_at
    };
  } catch {
    if (!previous) return null;
    const checkedAt = new Date().toISOString();
    const snapshot = applyPublicProofVisibility(previous, "off");
    emitPublicStatusRefreshTelemetry({
      binding,
      snapshot,
      status: "degraded",
      refresh_source: "retained_snapshot",
      checked_at: checkedAt
    });
    return { snapshot, status: "degraded" as PublicStatusRefreshState, checked_at: checkedAt };
  }
}

function hashStatusToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

type PublicStatusOrderBinding = {
  order_key: string;
  customer_id: string;
  job_id: string;
  order_number: string;
};

async function activePublicStatusToken(rawToken: string | undefined): Promise<
  | { error: string; status: 400 | 404 | 410; recovery_order_numbers?: string[] }
  | { tokenRecord: OrderStatusTokenRecord; orders: PublicStatusOrderBinding[] }
> {
  const token = rawToken?.trim();
  if (!token) {
    return { error: "Missing status token.", status: 400 };
  }

  const tokenRecord = await getOrderStatusToken(hashStatusToken(token));
  if (!tokenRecord || tokenRecord.status !== "Active") {
    return { error: "Order status link was not found.", status: 404 };
  }
  const orders: PublicStatusOrderBinding[] = tokenRecord.orders?.length
    ? tokenRecord.orders
    : [{
        order_key: tokenRecord.order_key,
        customer_id: tokenRecord.customer_id,
        job_id: tokenRecord.job_id,
        order_number: tokenRecord.order_number
      }];

  if (Date.parse(tokenRecord.expires_at) <= Date.now()) {
    return {
      error: "Order status link has expired.",
      status: 410,
      recovery_order_numbers: Array.from(new Set(orders.map((order) => order.order_number).filter(Boolean)))
    };
  }

  return {
    tokenRecord,
    orders: Array.from(new Map(orders.map((order) => [order.order_key, order])).values())
  };
}

function hashPublicLogValue(value: unknown) {
  return createHmac("sha256", publicStatusRateLimitPepper)
    .update(valueAsString(value).toLowerCase())
    .digest("hex")
    .slice(0, 16);
}

function publicStatusRequestIp(req: Request) {
  const forwardedFor = valueAsString(req.headers["x-forwarded-for"]).split(",")[0]?.trim();
  return forwardedFor || req.ip || "unknown";
}

function isPublicStatusRequestRateLimited(req: Request, email: string, orderNumbers: string[]) {
  const now = Date.now();
  const hashedIp = hashPublicLogValue(publicStatusRequestIp(req));
  const hashedEmail = hashPublicLogValue(email);
  const hashedOrders = orderNumbers.map((orderNumber) => hashPublicLogValue(orderNumber));
  const keys = [
    `ip:${hashedIp}`,
    `email:${hashedEmail}`,
    `request:${hashPublicLogValue(orderNumbers.join("|"))}:${hashedEmail}`,
    ...hashedOrders.flatMap((hashedOrder) => [`order:${hashedOrder}`, `pair:${hashedOrder}:${hashedEmail}`])
  ];

  for (const key of keys) {
    const current = publicStatusRateLimits.get(key);

    if (!current || current.resetAt <= now) {
      continue;
    }

    if (now - current.lastAt < publicStatusCooldownMs || current.count >= publicStatusRateLimitMax) {
      console.info("[pathfinder-status-link-rate-limited]", {
        key_type: key.split(":")[0],
        key_hash: key.split(":").slice(1).join(":"),
        reset_at: new Date(current.resetAt).toISOString()
      });
      return true;
    }
  }

  for (const key of keys) {
    const current = publicStatusRateLimits.get(key);

    if (!current || current.resetAt <= now) {
      publicStatusRateLimits.set(key, {
        count: 1,
        resetAt: now + publicStatusRateLimitWindowMs,
        lastAt: now
      });
      continue;
    }

    current.count += 1;
    current.lastAt = now;
  }

  return false;
}

function statusUrlForToken(token: string) {
  return `${publicStatusBaseUrl.replace(/\/$/, "")}/${encodeURIComponent(token)}`;
}

function normalizeOrderLookupValue(value: unknown) {
  return valueAsString(value).toUpperCase().replace(/\s+/g, "");
}

function requestedPublicStatusOrderNumbers(body: unknown) {
  if (!body || typeof body !== "object") {
    return [];
  }

  const record = body as Record<string, unknown>;
  const values = Array.isArray(record.order_numbers) ? record.order_numbers : [record.order_number];
  const seen = new Set<string>();

  return values
    .map((value) => valueAsString(value).trim())
    .filter((value) => {
      const normalized = normalizeOrderLookupValue(value);
      if (!normalized || seen.has(normalized)) {
        return false;
      }
      seen.add(normalized);
      return true;
    });
}

function rawBodyOrderCandidates(rawBody: unknown) {
  if (!rawBody || typeof rawBody !== "object") {
    return [];
  }

  const record = rawBody as Record<string, unknown>;
  return [
    record.order_number,
    record.ORDER_NUMBER,
    record.orderNumber,
    record.lift_order_id,
    record.LIFT_ORDER_ID
  ];
}

function directJobOrderLookupCandidates(job: ProcessingJobPreview) {
  return [
    job.target_order_number,
    job.lift_payload.order.ext_id,
    job.canonical_order.order.external_order_id,
    job.canonical_order.source.source_record_id,
    job.submit_request_masked.headers.Ext_ID
  ].filter(Boolean);
}

function jobOrderLookupCandidates(job: ProcessingJobPreview, attempts: SubmitAttempt[]) {
  return [
    ...directJobOrderLookupCandidates(job),
    ...attempts.flatMap((attempt) => [
      attempt.response.lift_order_id,
      attempt.ext_id,
      ...rawBodyOrderCandidates(attempt.response.raw_body)
    ])
  ].filter(Boolean);
}

function normalizeEmail(value: unknown) {
  return valueAsString(value).trim().toLowerCase();
}

function publicIntakeEmailAllowed(config: PublicIntakeConfig, email: string) {
  if (!config.require_email) {
    return true;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return false;
  }
  if (!config.allowed_email_domains.length) {
    return true;
  }
  const domain = email.split("@").pop() ?? "";
  return config.allowed_email_domains.includes(domain);
}

function publicIntakeSecretHash(namespace: string, value: string) {
  return createHmac("sha256", publicStatusRateLimitPepper)
    .update(`${namespace}\0${value}`)
    .digest("hex");
}

function publicIntakeEmailVerificationKey(challengeId: string) {
  return `intake-email:${publicIntakeSecretHash("challenge", challengeId)}`;
}

function publicIntakeEmailVerificationAvailable() {
  return publicIntakeEmailVerificationEnabled && getEmailRuntimeConfig().mode === "ses";
}

function publicIntakeEmailVerificationDebugAvailable() {
  return (
    publicIntakeEmailVerificationEnabled &&
    publicIntakeEmailVerificationDebugCode &&
    getEmailRuntimeConfig().mode === "log"
  );
}

function publicIntakeEmailVerificationOperational() {
  return publicIntakeEmailVerificationAvailable() || publicIntakeEmailVerificationDebugAvailable();
}

function isPublicIntakeEmailVerificationRateLimited(req: Request, publicKey: string, email: string) {
  const now = Date.now();
  const keys = [
    `intake-verify-ip:${hashPublicLogValue(publicStatusRequestIp(req))}`,
    `intake-verify-page:${hashPublicLogValue(publicKey)}`,
    `intake-verify-email:${hashPublicLogValue(email)}`
  ];

  for (const key of keys) {
    const current = publicIntakeEmailVerificationRateLimits.get(key);
    if (current && current.resetAt > now && current.count >= publicIntakeEmailVerificationRateLimitMax) {
      return true;
    }
  }

  for (const key of keys) {
    const current = publicIntakeEmailVerificationRateLimits.get(key);
    if (!current || current.resetAt <= now) {
      publicIntakeEmailVerificationRateLimits.set(key, { count: 1, resetAt: now + publicIntakeRateLimitWindowMs });
    } else {
      current.count += 1;
    }
  }
  return false;
}

async function verifiedPublicIntakeEmailRecord(
  config: PublicIntakeConfig,
  publicKey: string,
  email: string,
  body: Record<string, unknown>
) {
  if (!config.require_email_verification) {
    return null;
  }
  if (!publicIntakeEmailVerificationOperational()) {
    throw new Error("Email verification is temporarily unavailable for this order page.");
  }

  const challengeId = valueAsString(body.email_verification_challenge_id).trim();
  const verificationToken = valueAsString(body.email_verification_token).trim();
  if (!challengeId || !verificationToken) {
    throw new Error("Verify your work email before continuing.");
  }

  const record = await getPublicIntakeEmailVerification(publicIntakeEmailVerificationKey(challengeId));
  if (!record) {
    throw new Error("Email verification has expired. Request a new code.");
  }
  if (record.expires_at_epoch <= Math.floor(Date.now() / 1000)) {
    if (record.status !== "Expired") {
      await persistPublicIntakeEmailVerification({ ...record, status: "Expired", updated_at: new Date().toISOString() });
    }
    throw new Error("Email verification has expired. Request a new code.");
  }
  const validContext =
    record.public_key_hash === publicIntakeSecretHash("public-key", publicKey) &&
    record.email_hash === publicIntakeSecretHash("email", email) &&
    record.verification_token_hash === publicIntakeSecretHash("verification-token", verificationToken);
  if (!validContext || record.status !== "Verified") {
    throw new Error(record.status === "Consumed" ? "This verification has already been used." : "Verify your work email before continuing.");
  }
  return record;
}

function isPublicIntakeRateLimited(req: Request, publicKey: string, email: string) {
  const now = Date.now();
  const keys = [
    `intake-ip:${hashPublicLogValue(publicStatusRequestIp(req))}`,
    `intake-page:${hashPublicLogValue(publicKey)}`,
    `intake-email:${hashPublicLogValue(email)}`
  ];

  for (const key of keys) {
    const current = publicIntakeRateLimits.get(key);
    if (current && current.resetAt > now && current.count >= publicIntakeRateLimitMax) {
      return true;
    }
  }

  for (const key of keys) {
    const current = publicIntakeRateLimits.get(key);
    if (!current || current.resetAt <= now) {
      publicIntakeRateLimits.set(key, { count: 1, resetAt: now + publicIntakeRateLimitWindowMs });
    } else {
      current.count += 1;
    }
  }
  return false;
}

function workbookParseOptions(method: ImportMethod) {
  const sourceConfig = method.source_config;
  return {
    preferredSheetName: sourceConfig.detected_schema?.selected_sheet_name || undefined,
    headerRow: sourceConfig.header_row ?? undefined,
    headerRowCount: sourceConfig.header_row_count ?? undefined,
    quantityColumn: sourceConfig.quantity_column ?? undefined,
    ignoreRepeatedHeaders: sourceConfig.ignore_repeated_headers ?? true,
    referenceRowsMode: sourceConfig.reference_rows_mode ?? "rows_without_quantity",
    sheetHeaderOverrides: Object.fromEntries(
      Object.entries(sourceConfig.sheet_header_overrides ?? {}).map(([sheetName, override]) => [
        sheetName,
        {
          headerRow: override.header_row,
          headerRowCount: override.header_row_count
        }
      ])
    ),
    sheetConfigs: Object.fromEntries(
      Object.entries(sourceConfig.workbook_structure ?? {}).map(([sheetName, sheet]) => [
        sheetName,
        {
          role: sheet.role,
          enabled: sheet.enabled,
          sections: sheet.sections.map((section) => ({
            sectionId: section.section_id,
            label: section.label,
            lineKind: section.line_kind,
            headerRow: section.header_row,
            headerRowCount: section.header_row_count,
            headerSignature: section.header_signature,
            quantityColumn: section.quantity_column,
            missingQuantityBehavior: section.missing_quantity_behavior,
            required: section.required
          }))
        }
      ])
    )
  } as const;
}

function stableJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableJsonValue);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, stableJsonValue(entry)])
    );
  }
  return value;
}

function importMethodFingerprint(
  method: ImportMethod,
  route: OutputRoute,
  productMappings: CustomerProductMapping[] = []
) {
  const routeProductMappings = productMappings
    .filter(
      (mapping) =>
        mapping.output_route_id === route.output_route_id && mapping.status === "Mapped"
    )
    .map((mapping) => ({
      mapping_id: mapping.mapping_id,
      source_scope_id: mapping.source_scope_id ?? null,
      customer_product_key: mapping.customer_product_key,
      product_identifier_type: mapping.product_identifier_type,
      product_identifier_value: mapping.product_identifier_value,
      lift_unit_number: mapping.lift_unit_number,
      lift_product_id: mapping.lift_product_id ?? null,
      product_name: mapping.product_name,
      status: mapping.status
    }))
    .sort((left, right) => left.mapping_id.localeCompare(right.mapping_id));
  const contract = {
    import_method: {
      import_method_id: method.import_method_id,
      name: method.name,
      type: method.type,
      source: method.source,
      status: method.status,
      output_route_id: method.output_route_id,
      target_id: method.target_id,
      target_template: method.target_template,
      template_id: method.template_id,
      mappings: method.mappings,
      source_config: {
        wrike: method.source_config.wrike,
        selected_sheet_name: method.source_config.detected_schema?.selected_sheet_name ?? null,
        header_row: method.source_config.header_row ?? null,
        header_row_count: method.source_config.header_row_count ?? null,
        quantity_column: method.source_config.quantity_column ?? null,
        ignore_repeated_headers: method.source_config.ignore_repeated_headers ?? true,
        reference_rows_mode: method.source_config.reference_rows_mode ?? "rows_without_quantity",
        sheet_header_overrides: method.source_config.sheet_header_overrides ?? {},
        workbook_structure: method.source_config.workbook_structure ?? {}
      },
      workbook_sheet_policy: method.workbook_sheet_policy,
      product_resolution_config: method.product_resolution_config,
      product_resolution_overrides: method.product_resolution_overrides,
      order_name_resolution_config: method.order_name_resolution_config,
      ext_id_strategy: method.ext_id_strategy
    },
    output_route: {
      output_route_id: route.output_route_id,
      name: route.name,
      target_id: route.target_id,
      environment_id: route.environment_id,
      output_template_id: route.output_template_id,
      target_system: route.target_system,
      destination_account_name: route.destination_account_name,
      destination_account_id: route.destination_account_id,
      company_id: route.company_id,
      output_template: route.output_template,
      product_identifier_type: route.product_identifier_type,
      product_identifier_label: route.product_identifier_label,
      submit_profiles: route.submit_profiles,
      value_normalization_rules: route.value_normalization_rules,
      status: route.status
    },
    product_mappings: routeProductMappings
  };
  return createHash("sha256").update(JSON.stringify(stableJsonValue(contract))).digest("hex");
}

function wrikeEvidenceFingerprint(
  method: ImportMethod,
  route: OutputRoute,
  productMappings: CustomerProductMapping[],
  orderContext?: {
    contract_number: string;
    artwork_folder_url: string | null;
    task_title?: string;
    root_folder_id?: string;
    campaign_folder_id?: string;
    campaign_name?: string;
    order_attachment_url?: string | null;
    reference_proof_url?: string | null;
  }
) {
  const baseFingerprint = importMethodFingerprint(method, route, productMappings);
  return orderContext
    ? createHash("sha256")
        .update(
          JSON.stringify(
            stableJsonValue({
              schema_version: "wrike-qualified-order-context-v1",
              import_method_fingerprint: baseFingerprint,
              order_context: {
                contract_number: orderContext.contract_number,
                artwork_folder_url: orderContext.artwork_folder_url,
                order_attachment_url: orderContext.order_attachment_url,
                reference_proof_url: orderContext.reference_proof_url
              }
            })
          )
        )
        .digest("hex")
    : baseFingerprint;
}

async function parsePublicIntakeSource(body: Record<string, unknown>, method: ImportMethod) {
  const sourceFileName = valueAsString(body.source_file_name).trim();
  const fileBase64 = valueAsString(body.file_base64).replace(/^data:[^;]+;base64,/, "").trim();
  const pasteText = valueAsString(body.paste_text);

  if (!fileBase64 && !pasteText.trim()) {
    throw new Error("Upload an XLSX, XLS, or CSV file, or paste a grid before continuing.");
  }
  if (fileBase64 && pasteText.trim()) {
    throw new Error("Use either an uploaded file or a pasted grid, not both.");
  }
  if (fileBase64 && !/^[A-Za-z0-9+/]*={0,2}$/.test(fileBase64)) {
    throw new Error("The uploaded file could not be read.");
  }

  const bytes = fileBase64 ? Buffer.from(fileBase64, "base64") : Buffer.from(pasteText, "utf8");
  if (!bytes.byteLength || bytes.byteLength > publicIntakeMaxFileBytes) {
    throw new Error(`Order sources must be between 1 byte and ${Math.floor(publicIntakeMaxFileBytes / 1024 / 1024)} MB.`);
  }
  if (fileBase64 && !/\.(xlsx|xls|csv)$/i.test(sourceFileName)) {
    throw new Error("Choose an XLSX, XLS, or CSV file.");
  }

  const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const parsed = await parseWorkbookArrayBuffer(arrayBuffer, workbookParseOptions(method));
  return {
    parsed,
    sourceFileName: fileBase64 ? sourceFileName : "Pasted order grid.csv"
  };
}

function mappedRowValue(method: ImportMethod, row: ParsedSourceRow, targetField: string) {
  const sourceColumn = method.mappings.find((mapping) => mapping.targetField === targetField)?.sourceColumn;
  return sourceColumn ? row.values[sourceColumn] : null;
}

async function buildPublicIntakePreview(
  intake: NonNullable<Awaited<ReturnType<typeof getPublicIntakeMethodByKey>>>,
  body: Record<string, unknown>
) {
  const { customer, workspace, method } = intake;
  const { parsed, sourceFileName } = await parsePublicIntakeSource(body, method);
  const rows = parsed.parsed_order_rows.filter((row) => row.row_type === "order");
  if (!rows.length) {
    throw new Error("No order rows were found. Check the spreadsheet header and quantity column.");
  }
  if (rows.length > method.public_intake.max_order_rows) {
    throw new Error(`This order page accepts up to ${method.public_intake.max_order_rows} order rows at a time.`);
  }

  const outputRoute =
    workspace.output_routes.find((route) => route.output_route_id === method.output_route_id) ??
    workspace.output_routes.find((route) => route.output_route_id === workspace.primary_output_route_id) ??
    workspace.output_routes[0];
  if (!outputRoute || outputRoute.status !== "Active") {
    throw new Error("This order page is temporarily unavailable. Contact Vornan support.");
  }
  const resolutions = resolveProducts(rows, await listProductMappings(customer), method.product_resolution_config, outputRoute);
  const previewRows = rows.map((row, index) => {
    const resolution = resolutions[index];
    const rawQuantity = mappedRowValue(method, row, "lines[].quantity");
    const quantity = Number(rawQuantity);
    const quantityReady = Number.isFinite(quantity) && quantity > 0;
    const mapped = resolution?.status === "Mapped" && Boolean(resolution.resolved_product_identifier);
    return {
      sheet_name: row.sheet_name,
      row_number: row.row_number,
      product: resolution?.display_label || resolution?.customer_product_key || "Product not identified",
      quantity: quantityReady ? quantity : null,
      final_width: mappedRowValue(method, row, "lines[].dimensions.final_width"),
      final_height: mappedRowValue(method, row, "lines[].dimensions.final_height"),
      status: mapped && quantityReady ? "Ready" : "Needs review",
      message: !quantityReady ? "Quantity is missing or invalid." : mapped ? "Product mapping found." : "Vornan will review this product mapping."
    };
  });
  const reviewCount = previewRows.filter((row) => row.status !== "Ready").length;

  return {
    parsed,
    sourceFileName,
    response: {
      source_file_name: sourceFileName,
      sheet_name: parsed.sheetName,
      order_row_count: rows.length,
      reference_row_count: parsed.reference_rows.length,
      ready_row_count: rows.length - reviewCount,
      review_row_count: reviewCount,
      rows: previewRows
    }
  };
}

const publicEmailDomains = new Set([
  "aol.com",
  "icloud.com",
  "gmail.com",
  "googlemail.com",
  "hotmail.com",
  "live.com",
  "me.com",
  "msn.com",
  "outlook.com",
  "proton.me",
  "protonmail.com",
  "yahoo.com",
  "ymail.com"
]);

function emailDomain(value: unknown) {
  const email = normalizeEmail(value);
  const atIndex = email.lastIndexOf("@");
  const domain = atIndex >= 0 ? email.slice(atIndex + 1) : email;
  return domain.replace(/^\.+|\.+$/g, "");
}

function jobEmailCandidates(customer: LiftCustomer, job: ProcessingJobPreview) {
  const contacts = Array.isArray(job.canonical_order.contacts) ? job.canonical_order.contacts : [];
  return [
    customer.default_invoice_email_address,
    job.canonical_order.order.shipping?.email,
    job.lift_payload.order.shipping?.email,
    ...contacts.map((contact) => contact.email)
  ]
    .map(normalizeEmail)
    .filter(Boolean);
}

function approvedStatusAccessDomains(policy: StatusAccessPolicy | undefined) {
  return new Set(
    (policy?.approved_email_domains ?? [])
      .filter((domain) => domain.status === "Approved")
      .map((domain) => emailDomain(domain.domain))
      .filter((domain) => domain && !publicEmailDomains.has(domain))
  );
}

function globallyAllowedStatusAccessDomains() {
  return new Set(
    globalStatusAccessDomains
      .map((domain) => emailDomain(domain))
      .filter((domain) => domain && !publicEmailDomains.has(domain))
  );
}

function canSendPublicStatusLinkToEmail(
  workspace: PathfinderCustomerWorkspace,
  job: ProcessingJobPreview,
  email: string
) {
  const policy = workspace.status_access_policy;

  if (!policy?.allow_public_status_links) {
    return false;
  }

  const normalizedEmail = normalizeEmail(email);
  const domain = emailDomain(normalizedEmail);

  if (domain && globallyAllowedStatusAccessDomains().has(domain)) {
    return true;
  }

  if (policy.mode === "Invite only" || policy.mode === "Internal only") {
    return false;
  }

  const candidates = Array.from(new Set(jobEmailCandidates(workspace.customer, job)));

  if (candidates.length === 0) {
    return !publicStatusEmailMatchRequired && policy.mode === "Exact email or approved domain";
  }

  if (candidates.includes(normalizedEmail)) {
    return true;
  }

  if (policy.mode !== "Exact email or approved domain") {
    return false;
  }

  if (!domain || publicEmailDomains.has(domain)) {
    return false;
  }

  return approvedStatusAccessDomains(policy).has(domain);
}

async function findPathfinderJobByOrderNumber(orderNumber: string) {
  return (await findPathfinderJobsByOrderNumbers([orderNumber]))[0] ?? null;
}

async function findPathfinderJobsByOrderNumbers(orderNumbers: string[]) {
  const requestedOrderNumbers = new Set(orderNumbers.map(normalizeOrderLookupValue).filter(Boolean));
  const matchedJobs = new Map<string, ProcessingJobPreview>();

  if (!requestedOrderNumbers.size) {
    return [];
  }

  const jobs = [...(await listJobs())].sort((first, second) => Date.parse(second.updated_at) - Date.parse(first.updated_at));

  // Most public recovery requests use the confirmed Lift A-number already saved
  // on the job. Resolve those from the single jobs read before loading customer
  // workspaces or submit history; the previous per-job hydration made older
  // orders exceed API Gateway's request timeout.
  for (const job of jobs) {
    if (matchedJobs.size === requestedOrderNumbers.size) {
      break;
    }
    const matchedOrderNumber = directJobOrderLookupCandidates(job)
      .map(normalizeOrderLookupValue)
      .find((candidate) => requestedOrderNumbers.has(candidate) && !matchedJobs.has(candidate));

    if (matchedOrderNumber) {
      matchedJobs.set(matchedOrderNumber, job);
    }
  }

  const customerCache = new Map<string, LiftCustomer>();
  const workspaceCache = new Map<string, PathfinderCustomerWorkspace>();
  const customerForJob = async (job: ProcessingJobPreview) => {
    const cached = customerCache.get(job.customer_id);
    if (cached) return cached;
    const customer = await findLiftCustomer(job.customer_id);
    customerCache.set(job.customer_id, customer);
    return customer;
  };
  const workspaceForJob = async (job: ProcessingJobPreview) => {
    const cached = workspaceCache.get(job.customer_id);
    if (cached) return cached;
    const workspace = await getOrCreateWorkspace(await customerForJob(job));
    workspaceCache.set(job.customer_id, workspace);
    return workspace;
  };

  // Retain the legacy Ext ID / submit-response lookup for older unreconciled
  // jobs, but only after the direct Lift-order pass and from cached workspaces.
  if (matchedJobs.size < requestedOrderNumbers.size) {
    for (const job of jobs) {
      if (matchedJobs.size === requestedOrderNumbers.size) break;
      const workspace = await workspaceForJob(job);
      const attempts = (workspace.submit_attempts ?? []).filter((attempt) => attempt.job_id === job.job_id);
      const matchedOrderNumber = jobOrderLookupCandidates(job, attempts)
        .map(normalizeOrderLookupValue)
        .find((candidate) => requestedOrderNumbers.has(candidate) && !matchedJobs.has(candidate));
      if (matchedOrderNumber) matchedJobs.set(matchedOrderNumber, job);
    }
  }

  const matches = await Promise.all(orderNumbers.map(async (orderNumber) => {
    const job = matchedJobs.get(normalizeOrderLookupValue(orderNumber));
    if (!job) return null;
    const customer = await customerForJob(job);
    const workspace = await workspaceForJob(job);
    return {
      customer,
      workspace,
      job,
      attempts: (workspace.submit_attempts ?? []).filter((attempt) => attempt.job_id === job.job_id)
    };
  }));
  return matches.filter((match): match is NonNullable<typeof match> => Boolean(match));
}

async function createPublicStatusLinkForJobs(args: {
  orders: Array<{ customer: LiftCustomer; jobId: string }>;
  createdByEmail?: string | null;
  requestedEmail?: string | null;
}) {
  const results: Array<Exclude<Awaited<ReturnType<typeof buildInternalOrderSnapshotForJob>>, { error: string }>> = [];
  let firstError: Awaited<ReturnType<typeof buildInternalOrderSnapshotForJob>> | null = null;
  const seenOrderKeys = new Set<string>();

  for (const order of args.orders) {
    const result = await buildInternalOrderSnapshotForJob(order.customer, order.jobId);

    if ("error" in result) {
      firstError ??= result;
      continue;
    }

    const orderKey = `${result.snapshot.customer.submit_customer_name}:${result.context.orderNumber}:${result.context.job.job_id}`;
    if (!seenOrderKeys.has(orderKey)) {
      seenOrderKeys.add(orderKey);
      results.push(result);
    }
  }

  if (!results.length) {
    return firstError ?? { error: "No order status snapshots could be created.", errorStatus: 404 };
  }

  const snapshots = results.map((result) =>
    publicOrderStatusSnapshotFromInternal(
      result.snapshot,
      result.context.workspace.status_access_policy.proof_visibility
    )
  );
  const snapshot = snapshots[0];
  const primaryResult = results[0];
  const rawToken = randomBytes(32).toString("base64url");
  const nowIso = new Date().toISOString();
  const tokenDeadlines = publicStatusTokenDeadlines({
    activeDays: publicStatusTokenDays,
    expiredRetentionDays: publicStatusExpiredTokenRetentionDays
  });
  const emailMode = args.requestedEmail ? getEmailRuntimeConfig().mode : null;
  const tokenRecord = {
    token_hash: hashStatusToken(rawToken),
    order_key: snapshot.order_key,
    customer_id: primaryResult.context.job.customer_id,
    job_id: primaryResult.context.job.job_id,
    order_number: primaryResult.context.orderNumber,
    orders: results.map((result, index) => ({
      order_key: snapshots[index].order_key,
      customer_id: result.context.job.customer_id,
      job_id: result.context.job.job_id,
      order_number: result.context.orderNumber
    })),
    status: "Active" as const,
    created_at: nowIso,
    updated_at: nowIso,
    expires_at: tokenDeadlines.expires_at,
    expires_at_epoch: tokenDeadlines.expires_at_epoch,
    purge_at_epoch: tokenDeadlines.purge_at_epoch,
    created_by_email: args.createdByEmail ?? null,
    requested_email_hash: args.requestedEmail ? hashPublicLogValue(args.requestedEmail) : null,
    requested_email_masked: args.requestedEmail ? maskEmailAddress(args.requestedEmail) : null,
    email_delivery: emailMode
      ? {
          mode: emailMode,
          status: "Pending" as const,
          provider_message_id: null,
          error: null,
          updated_at: nowIso
        }
      : null
  };

  for (const statusSnapshot of snapshots) {
    await persistPublicOrderStatusSnapshot(statusSnapshot);
  }
  await persistOrderStatusToken(tokenRecord);

  return {
    status_url: statusUrlForToken(rawToken),
    token: rawToken,
    expires_at: tokenRecord.expires_at,
    token_record: tokenRecord,
    snapshot,
    snapshots,
    context: primaryResult.context,
    contexts: results.map((result) => result.context)
  };
}

async function createPublicStatusLinkForJob(args: {
  customer: LiftCustomer;
  jobId: string;
  createdByEmail?: string | null;
  requestedEmail?: string | null;
}) {
  return createPublicStatusLinkForJobs({
    orders: [{ customer: args.customer, jobId: args.jobId }],
    createdByEmail: args.createdByEmail,
    requestedEmail: args.requestedEmail
  });
}

async function sendPublicStatusLinkEmail(args: {
  email: string;
  orderNumbers: string[];
  customerNames?: string[];
  statusUrl: string;
  expiresAt: string;
}): Promise<TransactionalEmailResult> {
  const result = await sendTransactionalEmail(
    buildStatusLinkEmail({
      to: args.email,
      statusUrl: args.statusUrl,
      expiresAt: args.expiresAt,
      orderNumbers: args.orderNumbers,
      customerNames: args.customerNames
    })
  );

  console.info("[pathfinder-status-link-email]", {
    mode: result.mode,
    status: result.status,
    provider_message_id: result.provider_message_id ?? null,
    to: maskEmailAddress(args.email),
    order_count: args.orderNumbers.length,
    order_number_hashes: args.orderNumbers.map(hashPublicLogValue),
    expires_at: args.expiresAt
  });

  return result;
}

function synthesizeParsedRows(sourceGrid: SourceGrid): ParsedSourceRow[] {
  return sourceGrid.rows.map((values, index) => ({
    sheet_name: "Imported Grid",
    row_number: index + 2,
    row_type: "order",
    scope_id: "Imported Grid::default",
    section_id: "default",
    section_label: "Imported Grid order lines",
    line_kind: "print",
    values
  }));
}

function sourceSheetsFromGrid(sourceGrid: SourceGrid): ParsedWorkbookSheet[] {
  const parsedRows = synthesizeParsedRows(sourceGrid);
  return [
    {
      sheet_name: "Imported Grid",
      role: "order_lines",
      columns: sourceGrid.columns,
      order_row_count: sourceGrid.rows.length,
      reference_row_count: 0,
      incomplete_row_count: 0,
      parsed_rows: parsedRows,
      sections: [
        {
          scope_id: "Imported Grid::default",
          section_id: "default",
          label: "Imported Grid order lines",
          line_kind: "print",
          columns: sourceGrid.columns,
          header_row: 1,
          header_row_count: 1,
          quantity_column: null,
          quantity_value_rules: [],
          missing_quantity_behavior: "reference",
          order_row_count: sourceGrid.rows.length,
          reference_row_count: 0,
          incomplete_row_count: 0,
          parsed_rows: parsedRows
        }
      ]
    }
  ];
}

function buildMappingFromRow(
  row: ParsedSourceRow,
  config: ProductResolutionConfig,
  timestamp: string,
  route: OutputRoute
) {
  const customerProductKey = productKeyForRow(row, config);
  const sendsGeneratedIdentifier = config.mode === "send_derived_unit" || config.strategy === "direct_lift_unit_number";
  const sourceColumns =
    config.strategy === "composite_key"
      ? config.composite_columns
      : config.strategy === "direct_lift_unit_number"
        ? [config.direct_unit_number_column ?? config.source_column]
        : [config.source_column];

  return {
    mapping_id: mappingIdFromKey(`${row.scope_id}::${customerProductKey}`),
    output_route_id: route.output_route_id,
    target_id: route.target_id,
    target_template: route.output_template,
    source_scope_id: row.scope_id,
    customer_product_key: customerProductKey,
    display_label: buildDisplayLabel(row, config),
    source_columns: sourceColumns.filter(Boolean),
    product_identifier_type: route.product_identifier_type,
    product_identifier_value: sendsGeneratedIdentifier ? customerProductKey : null,
    lift_unit_number:
      route.product_identifier_type === "lift_unit_number" && sendsGeneratedIdentifier ? customerProductKey : null,
    lift_product_id:
      route.product_identifier_type === "lift_product_id" && sendsGeneratedIdentifier ? customerProductKey : null,
    product_name: valueAsString(rowValue(row, "DESCRIPTION")) || valueAsString(rowValue(row, "SIGN TYPE")) || null,
    status: ((config.mode === "send_derived_unit" || config.strategy === "direct_lift_unit_number") && customerProductKey
      ? "Mapped"
      : "Unmapped") as ProductMappingStatus,
    mapping_source: "Observed order",
    source_file_name: null,
    last_seen_examples: [
      {
        sheet_name: row.sheet_name,
        row_number: row.row_number,
        description: valueAsString(rowValue(row, "DESCRIPTION")) || null,
        sign_type: valueAsString(rowValue(row, "SIGN TYPE")) || null,
        media_type: valueAsString(rowValue(row, "Media Type")) || null,
        final_width: productDimensionValue(row, "width"),
        final_height: productDimensionValue(row, "height")
      }
    ],
    created_at: timestamp,
    updated_at: timestamp
  } satisfies CustomerProductMapping;
}

function resolvedIdentifierForRoute(mapping: CustomerProductMapping, route: OutputRoute) {
  if (route.product_identifier_type === "lift_product_id") {
    return (
      mapping.lift_product_id ??
      (mapping.product_identifier_type === "lift_product_id" ? mapping.product_identifier_value : null) ??
      null
    );
  }
  if (route.product_identifier_type === "lift_unit_number") {
    return (
      mapping.lift_unit_number ??
      (mapping.product_identifier_type === "lift_unit_number" ? mapping.product_identifier_value : null) ??
      null
    );
  }
  return mapping.product_identifier_type === route.product_identifier_type
    ? mapping.product_identifier_value ?? null
    : null;
}

function detectAmbiguousKeys(rows: ParsedSourceRow[], config: ProductResolutionConfig) {
  const signaturesByKey = new Map<string, Set<string>>();
  rows.forEach((row) => {
    const key = productKeyForRow(row, config);
    const signature = buildCompositeValue(row, config.composite_columns);
    if (!key || !signature) {
      return;
    }
    const signatures = signaturesByKey.get(key) ?? new Set<string>();
    signatures.add(signature);
    signaturesByKey.set(key, signatures);
  });

  return new Set(
    Array.from(signaturesByKey.entries())
      .filter(([, signatures]) => signatures.size > 1)
      .map(([key]) => key)
  );
}

function resolveProducts(
  rows: ParsedSourceRow[],
  existingMappings: CustomerProductMapping[],
  config: ProductResolutionConfig,
  route: OutputRoute
) {
  const mappingsByKey = new Map(
    existingMappings
      .filter(
        (mapping) =>
          mapping.output_route_id === route.output_route_id &&
          (!mapping.source_scope_id || rows.some((row) => row.scope_id === mapping.source_scope_id))
      )
      .map((mapping) => [`${mapping.source_scope_id ?? "*"}::${mapping.customer_product_key}`, mapping])
  );
  const ambiguousKeys = config.strategy === "derived_key" ? detectAmbiguousKeys(rows, config) : new Set<string>();

  return rows.map((row, index) => {
    const key = productKeyForRow(row, config);
    const savedMapping = mappingsByKey.get(`${row.scope_id}::${key}`) ?? mappingsByKey.get(`*::${key}`);
    const fallbackMapping = buildMappingFromRow(row, config, new Date().toISOString(), route);
    const mapping = savedMapping ?? fallbackMapping;
    const directUnitNumber =
      config.strategy === "direct_lift_unit_number"
        ? valueAsString(rowValue(row, config.direct_unit_number_column ?? config.source_column))
        : key;
    let status: ProductMappingStatus = mapping.status;
    let resolvedProductIdentifier = resolvedIdentifierForRoute(mapping, route);
    let message = `Resolved to approved ${route.product_identifier_label}.`;

    if (config.strategy === "direct_lift_unit_number") {
      resolvedProductIdentifier = directUnitNumber;
      status = resolvedProductIdentifier ? "Mapped" : "Unmapped";
      message = resolvedProductIdentifier
        ? `Using source value as ${route.product_identifier_label}.`
        : "Source product identifier is blank.";
    } else if (config.mode === "send_derived_unit") {
      resolvedProductIdentifier = directUnitNumber;
      status = resolvedProductIdentifier ? "Mapped" : "Unmapped";
      message = resolvedProductIdentifier
        ? `Using generated value as ${route.product_identifier_label}.`
        : "Generated product identifier is blank.";
    } else if (ambiguousKeys.has(key) && !resolvedIdentifierForRoute(mapping, route)) {
      status = "Ambiguous";
      resolvedProductIdentifier = null;
      message = "Generated key matches multiple product signatures; use composite fallback or approve a mapping.";
    } else if (!resolvedIdentifierForRoute(mapping, route) || mapping.status !== "Mapped") {
      status = key ? "Unmapped" : "Unmapped";
      resolvedProductIdentifier = null;
      message = `Product key needs a ${route.product_identifier_label} mapping for this output route.`;
    }

    return {
      output_route_id: route.output_route_id,
      source_scope_id: row.scope_id,
      source_sheet_name: row.sheet_name,
      source_row_number: row.row_number,
      line_number: index + 1,
      strategy: config.strategy,
      mode: config.mode,
      customer_product_key: key,
      display_label: mapping.display_label,
      source_columns: mapping.source_columns,
      resolved_product_identifier: resolvedProductIdentifier,
      resolved_unit_number:
        route.product_identifier_type === "lift_unit_number"
          ? resolvedProductIdentifier
          : mapping.lift_unit_number ?? null,
      resolved_product_id:
        route.product_identifier_type === "lift_product_id"
          ? resolvedProductIdentifier
          : mapping.lift_product_id ?? null,
      product_name: mapping.product_name,
      status,
      message
    } satisfies ProductResolutionResult;
  });
}

function resolveProductsByScope(
  rows: ParsedSourceRow[],
  existingMappings: CustomerProductMapping[],
  defaultConfig: ProductResolutionConfig,
  overrides: Record<string, ProductResolutionConfig>,
  route: OutputRoute
) {
  const rowsByScope = new Map<string, ParsedSourceRow[]>();
  rows.forEach((row) => {
    rowsByScope.set(row.scope_id, [...(rowsByScope.get(row.scope_id) ?? []), row]);
  });
  const resultByLocation = new Map<string, ProductResolutionResult>();
  rowsByScope.forEach((scopeRows, scopeId) => {
    const config = overrides[scopeId] ?? defaultConfig;
    resolveProducts(scopeRows, existingMappings, config, route).forEach((result) => {
      resultByLocation.set(`${result.source_scope_id}::${result.source_row_number}`, result);
    });
  });
  return rows.map((row, index) => {
    const result = resultByLocation.get(`${row.scope_id}::${row.row_number}`);
    if (!result) {
      throw new Error(`Product resolution did not return ${row.scope_id} row ${row.row_number}.`);
    }
    return { ...result, line_number: index + 1 };
  });
}

function submitProfileForRoute(route: OutputRoute, requestedProfileId?: string): SubmitProfile {
  const enabledProfiles = route.submit_profiles.filter((profile) => profile.enabled);
  return (
    enabledProfiles.find((profile) => profile.profile_id === requestedProfileId) ??
    enabledProfiles.find((profile) => profile.mode === "sandbox_customer") ??
    enabledProfiles.find((profile) => profile.mode === "live_customer") ??
    route.submit_profiles[0]
  );
}

function submitCustomerForProfile(customer: LiftCustomer, profile: SubmitProfile) {
  if (profile.mode === "sandbox_customer" && profile.customer_override) {
    return {
      lift_customer_id: profile.customer_override.lift_customer_id,
      customer_name: profile.customer_override.customer_name
    };
  }

  return {
    lift_customer_id: customer.lift_customer_id,
    customer_name: customer.customer_name
  };
}

function routeEnvironmentForTarget(target: TargetConfig, route: OutputRoute) {
  return target.environments.find((candidate) => candidate.environment_id === route.environment_id) ?? null;
}

function liftDocumentOutputFieldsForRoute(
  target: TargetConfig,
  route: OutputRoute
): LiftOrderDocumentOutputFields {
  const template = target.output_templates.find(
    (candidate) => candidate.output_template_id === route.output_template_id
  );
  const outputField = (canonicalField: string, fallback: string) => {
    const sourceColumn = template?.canonical_mappings.find(
      (mapping) => mapping.targetField === canonicalField && /^body:order\.[A-Za-z][A-Za-z0-9_]{0,63}$/.test(mapping.sourceColumn)
    )?.sourceColumn;
    return sourceColumn?.slice("body:order.".length) || fallback;
  };
  return {
    order_attachment: outputField("order.order_attachment", "order_attachment"),
    artwork_folder_url: outputField("order.artwork_folder_url", "artwork_folder_url"),
    reference_proof_url: outputField("order.reference_proof_url", "reference_proof_url")
  };
}

function submitProfileFromJob(route: OutputRoute, job: ProcessingJobPreview): SubmitProfile {
  const profile = route.submit_profiles.find((candidate) => candidate.profile_id === job.submit_profile_id);
  if (profile) {
    return profile;
  }

  return {
    profile_id: job.submit_profile_id,
    name: job.submit_profile_name,
    mode: job.submit_mode,
    enabled: true,
    customer_override: job.sandbox
      ? {
          lift_customer_id: job.submit_customer_id,
          customer_name: job.submit_customer_name
        }
      : null
  };
}

async function refreshJobSubmitCertification(customer: LiftCustomer, job: ProcessingJobPreview) {
  const workspace = await getOrCreateWorkspace(customer);
  const outputRoute = workspace.output_routes.find((route) => route.output_route_id === job.output_route_id);

  if (!outputRoute) {
    throw new Error("Preview job output route could not be found.");
  }

  const target = (await getTarget(outputRoute.target_id, false)) as TargetConfig | null;
  if (!target) {
    throw new Error("Preview job target could not be found.");
  }

  const submitProfile = submitProfileFromJob(outputRoute, job);
  const routeEnvironment = routeEnvironmentForTarget(target, outputRoute);
  const unmaskedSubmitRequest = buildLiftSubmitRequest(job.lift_payload, liftConfigForRoute(target, outputRoute));
  const submitRequestMasked = maskLiftSubmitRequest(unmaskedSubmitRequest);
  const submitValidation = validateSubmitReadiness(unmaskedSubmitRequest, job.lift_payload, submitProfile, outputRoute);
  const liftPayloadValidation = job.lift_validation.filter((message) => !message.code.startsWith("SUBMIT-"));
  const certification = buildSubmitCertification({
    state: job.state,
    canonicalValidation: job.canonical_validation,
    liftValidation: liftPayloadValidation,
    submitValidation,
    unresolvedProducts: job.unresolved_products,
    request: unmaskedSubmitRequest,
    payload: job.lift_payload,
    profile: submitProfile,
    route: outputRoute,
    environment: routeEnvironment
  });
  const submitIntegrity = buildSubmitIntegritySnapshot({
    payload: job.lift_payload,
    submit_request_masked: submitRequestMasked,
    source_document_publications: job.source_document_publications,
    json_artwork_binding: job.json_artwork_binding,
    prepaid_submit_binding: job.prepaid_submit_binding
  });

  return persistJobSnapshot(customer, {
    ...job,
    lift_validation: [...liftPayloadValidation, ...submitValidation],
    submit_certification: certification,
    submit_integrity: submitIntegrity,
    submit_request_masked: submitRequestMasked
  });
}

function isPlaceholderSecret(value?: string | null) {
  if (!value) {
    return true;
  }
  return /TBD|SECRET|REFERENCE|^\*+$/i.test(value);
}

function environmentRoleKey(environmentName: string, role?: string): LiftTargetConfig["active_environment"] {
  const normalized = `${role ?? ""} ${environmentName}`.toUpperCase();
  return normalized.includes("PROD") ? "PROD" : "QA1";
}

function liftConfigForRoute(target: TargetConfig, route: OutputRoute): LiftTargetConfig {
  const environment =
    target.environments.find((candidate) => candidate.environment_id === route.environment_id) ??
    target.environments.find((candidate) => candidate.name === target.lift.active_environment) ??
    target.environments[0];
  const activeEnvironment = environment
    ? environmentRoleKey(environment.name, environment.role)
    : target.lift.active_environment;
  const endpointUrl = environment?.endpoint_url ?? target.lift.environments[activeEnvironment].endpoint_url;
  const companyId = route.company_id ?? environment?.headers.Company ?? target.lift.headers.Company;

  return {
    ...target.lift,
    active_environment: activeEnvironment,
    environments: {
      ...target.lift.environments,
      [activeEnvironment]: {
        endpoint_url: endpointUrl
      }
    },
    headers: {
      ...target.lift.headers,
      Company: companyId
    },
    credentials: {
      User: environment?.credentials.User ?? target.lift.credentials.User,
      Password: environment?.credentials.Password ?? target.lift.credentials.Password
    }
  };
}

export function validateSubmitReadiness(
  request: LiftSubmitRequest,
  payload: LiftOrderPayload,
  profile: SubmitProfile,
  route: OutputRoute
): ValidationMessage[] {
  const messages: ValidationMessage[] = validateEcommSubmitIdentity(route.output_template_id, request, payload);

  if (!request.endpoint_url?.trim()) {
    messages.push({
      severity: "FAIL",
      code: "SUBMIT-ENDPOINT",
      object: "submit.request",
      field: "endpoint_url",
      message: "Output route has no endpoint URL for the selected environment.",
      suggested_action: "Open Targets, choose the route target, and configure the selected environment endpoint."
    });
  }

  if (request.headers.Ext_ID !== payload.order.ext_id) {
    messages.push({
      severity: "FAIL",
      code: "SUBMIT-EXT-ID",
      object: "submit.headers",
      field: "headers.Ext_ID",
      message: "Submit header Ext_ID must match body.order.ext_id.",
      suggested_action: "Map the header Ext_ID and body order.ext_id to the same canonical order field."
    });
  }

  if (!payload.order.order_title?.trim()) {
    messages.push({
      severity: "FAIL",
      code: "SUBMIT-ORDER-TITLE",
      object: "submit.body",
      field: "body.order.order_title",
      message: "Lift submit requires a resolved order title.",
      suggested_action: "Enable Order Name Resolution on the Import Method and generate a new preview job."
    });
  }

  if (!request.headers.Company?.trim()) {
    messages.push({
      severity: "FAIL",
      code: "SUBMIT-COMPANY",
      object: "submit.headers",
      field: "headers.Company",
      message: "Lift Company header is required for this output route.",
      suggested_action: "Set the route Company ID or environment Company header."
    });
  }

  if (!request.headers.User?.trim() || isPlaceholderSecret(request.headers.User)) {
    messages.push({
      severity: "WARNING",
      code: "SUBMIT-USER",
      object: "submit.headers",
      field: "headers.User",
      message: "Submit username is still a placeholder.",
      suggested_action: "Add the Lift import username before enabling real submission."
    });
  }

  if (!request.headers.Password?.trim() || isPlaceholderSecret(request.headers.Password)) {
    messages.push({
      severity: "WARNING",
      code: "SUBMIT-PASSWORD",
      object: "submit.headers",
      field: "headers.Password",
      message: "Submit password is still a placeholder or masked value.",
      suggested_action: "Add the Lift import password before enabling real submission."
    });
  }

  if (
    profile.mode === "sandbox_customer" &&
    profile.customer_override?.lift_customer_id &&
    payload.customer.lift_customer_id !== profile.customer_override.lift_customer_id
  ) {
    messages.push({
      severity: "FAIL",
      code: "SUBMIT-CUSTOMER-MISMATCH",
      object: "submit.profile",
      field: "customer.lift_customer_id",
      message: "Lift payload customer does not match the selected sandbox submit profile.",
      suggested_action: "Regenerate the preview after choosing the correct submit profile."
    });
  }

  messages.push({
    severity: "PASS",
    code: profile.mode === "sandbox_customer" ? "SUBMIT-SANDBOX" : "SUBMIT-CUSTOMER",
    object: "submit.profile",
    field: "submit_profile",
    message:
      profile.mode === "sandbox_customer"
        ? `Sandbox submit will use ${profile.customer_override?.customer_name ?? "the sandbox customer"} while preserving the source customer in audit fields.`
        : "Submit preview will use the selected customer identity.",
    suggested_action:
      profile.mode === "sandbox_customer"
        ? "Use this for test orders even when targeting the production Lift endpoint."
        : "Use sandbox submit profile for non-customer-facing test orders."
  });

  messages.push({
    severity: "PASS",
    code: "SUBMIT-ROUTE",
    object: "submit.route",
    field: "output_route_id",
    message: `Submit preview uses output route ${route.name}.`
  });

  return messages;
}

function certificationItem(
  item_id: string,
  label: string,
  passed: boolean,
  blockedMessage: string,
  passedMessage: string,
  suggested_action?: string,
  action_key?: SubmitCertificationActionKey
): SubmitCertificationItem {
  return {
    item_id,
    label,
    status: passed ? "Passed" : "Blocked",
    blocking: !passed,
    message: passed ? passedMessage : blockedMessage,
    suggested_action: passed ? undefined : suggested_action,
    action_key: passed ? undefined : action_key
  };
}

export function buildSubmitCertification(args: {
  state: ProcessingJobPreview["state"];
  canonicalValidation: ValidationMessage[];
  liftValidation: ValidationMessage[];
  submitValidation: ValidationMessage[];
  unresolvedProducts: CustomerProductMapping[];
  request: LiftSubmitRequest;
  payload: LiftOrderPayload;
  profile: SubmitProfile;
  route: OutputRoute;
  environment: TargetEnvironment | null;
}): SubmitCertification {
  const canonicalFailures = args.canonicalValidation.filter((message) => message.severity === "FAIL");
  const liftFailures = args.liftValidation.filter((message) => message.severity === "FAIL");
  const submitFailures = args.submitValidation.filter((message) => message.severity === "FAIL");
  const previewStateCanSubmit = args.state === "Ready";
  const placeholderCredentialWarnings = args.submitValidation.filter((message) =>
    ["SUBMIT-USER", "SUBMIT-PASSWORD"].includes(message.code)
  );
  const sandboxSubmitAllowed = args.profile.mode === "sandbox_customer" || liveCustomerSubmitAllowed;
  const items: SubmitCertificationItem[] = [
    certificationItem(
      "preview-state",
      "Preview state",
      previewStateCanSubmit,
      `Preview is ${args.state}, not Ready.`,
      "Preview job is Ready.",
      args.state === "Submit Failed" || args.state === "Submitted"
        ? "Reconcile the existing submit attempt before generating and reviewing a new preview."
        : "Resolve blocking preview validation or product mapping issues.",
      args.unresolvedProducts.length ? "product-map" : "manual-import"
    ),
    certificationItem(
      "canonical-validation",
      "Canonical Order validation",
      canonicalFailures.length === 0,
      `${canonicalFailures.length} Canonical Order failure${canonicalFailures.length === 1 ? "" : "s"} must be resolved.`,
      "Canonical Order has no blocking failures.",
      canonicalFailures[0]?.suggested_action,
      "field-mapping"
    ),
    certificationItem(
      "lift-validation",
      "Lift payload validation",
      liftFailures.length === 0,
      `${liftFailures.length} Lift payload failure${liftFailures.length === 1 ? "" : "s"} must be resolved.`,
      "Lift payload has no blocking failures.",
      liftFailures[0]?.suggested_action,
      liftFailures.some((message) => message.code === "LIFT-UNIT") ? "product-map" : "manual-import"
    ),
    certificationItem(
      "submit-readiness",
      "Submit request validation",
      submitFailures.length === 0,
      `${submitFailures.length} submit request failure${submitFailures.length === 1 ? "" : "s"} must be resolved.`,
      "Submit request has no blocking failures.",
      submitFailures[0]?.suggested_action,
      submitFailures.some((message) => message.code === "SUBMIT-CUSTOMER-MISMATCH") ? "manual-import" : "target-environments"
    ),
    certificationItem(
      "product-resolution",
      "Product resolution",
      args.unresolvedProducts.length === 0,
      `${args.unresolvedProducts.length} product key${args.unresolvedProducts.length === 1 ? "" : "s"} need mapping.`,
      "Every order line has an approved product identifier.",
      "Approve unresolved product keys in Output Product Map.",
      "product-map"
    ),
    certificationItem(
      "route-status",
      "Output route status",
      args.route.status === "Active",
      `Output route is ${args.route.status}.`,
      "Output route is Active.",
      "Set the route status to Active before submitting.",
      "target-output-routes"
    ),
    certificationItem(
      "environment-status",
      "Target environment status",
      args.environment?.status === "Active",
      args.environment
        ? `Target environment ${args.environment.name} is ${args.environment.status}.`
        : "Output route target environment could not be found.",
      args.environment ? `Target environment ${args.environment.name} is Active.` : "Target environment is Active.",
      "Set the selected Target Environment to Active before submitting.",
      "target-environments"
    ),
    certificationItem(
      "endpoint",
      "Endpoint configured",
      Boolean(args.request.endpoint_url?.trim()),
      "Selected route environment has no endpoint URL.",
      `Endpoint is ${args.request.endpoint_url}.`,
      "Configure the selected Target Environment endpoint.",
      "target-environments"
    ),
    certificationItem(
      "ext-id",
      "Ext_ID equality",
      args.request.headers.Ext_ID === args.payload.order.ext_id && Boolean(args.payload.order.ext_id?.trim()),
      "Header Ext_ID must match body.order.ext_id.",
      "Header Ext_ID matches body.order.ext_id.",
      "Map both values to the same canonical order id.",
      "target-output-templates"
    ),
    certificationItem(
      "company",
      "Company header",
      Boolean(args.request.headers.Company?.trim()),
      "Company header is missing.",
      `Company header is ${args.request.headers.Company}.`,
      "Set the route Company ID or environment Company header.",
      "target-output-routes"
    ),
    certificationItem(
      "credentials",
      "Lift credentials",
      placeholderCredentialWarnings.length === 0,
      "Lift import credentials are placeholders or masked values.",
      "Lift import credentials are configured.",
      "Enter the Lift import username and password in Target Environment settings.",
      "target-environments"
    ),
    {
      item_id: "submit-profile",
      label: "Submit profile",
      status: sandboxSubmitAllowed ? "Passed" : "Blocked",
      blocking: !sandboxSubmitAllowed,
      message:
        args.profile.mode === "sandbox_customer"
          ? `Sandbox profile selected: ${args.profile.customer_override?.customer_name ?? args.profile.name}.`
          : liveCustomerSubmitAllowed
            ? `Live customer profile selected: ${args.profile.name}; live customer submits are explicitly allowed.`
            : `Live customer profile selected: ${args.profile.name}. Sandbox submit is required by default.`,
      suggested_action:
        args.profile.mode === "sandbox_customer"
          ? "This is the preferred profile for first production-endpoint tests."
          : liveCustomerSubmitAllowed
            ? undefined
            : "Choose Sandbox · LTL Demo for first production-endpoint tests, or explicitly allow live customer submits.",
      action_key: args.profile.mode === "sandbox_customer" || liveCustomerSubmitAllowed ? undefined : "manual-import"
    },
    certificationItem(
      "submit-profile-enabled",
      "Submit profile enabled",
      args.profile.enabled,
      `Submit profile ${args.profile.name} is disabled on this output route.`,
      `Submit profile ${args.profile.name} is enabled.`,
      "Enable this submit profile on the Output Route or choose another profile.",
      "target-output-routes"
    ),
    {
      item_id: "lift-transport-mode",
      label: "Lift transport mode",
      status: liftSubmitTransportMode === "dry_run" ? "Blocked" : "Passed",
      blocking: liftSubmitTransportMode === "dry_run",
      message:
        liftSubmitTransportMode === "live"
          ? "Lift transport mode is live; Pathfinder will make the external POST when all other gates pass."
          : liftSubmitTransportMode === "mock"
            ? `Lift transport mode is mock; Pathfinder will simulate Lift response scenario ${liftMockScenario}.`
            : "Lift transport mode is dry_run; Pathfinder will record a dry run instead of calling Lift.",
      suggested_action:
        liftSubmitTransportMode === "dry_run"
          ? "Set PATHFINDER_LIFT_TRANSPORT_MODE=mock for submit rehearsal or live for the first real sandbox-lane submit."
          : undefined,
      action_key: liftSubmitTransportMode === "dry_run" ? "target-health" : undefined
    },
    {
      item_id: "external-submit-gate",
      label: "External submit feature gate",
      status: externalLiftSubmitEnabled ? "Passed" : "Blocked",
      blocking: !externalLiftSubmitEnabled,
      message: externalLiftSubmitEnabled
        ? "External Lift submit is enabled for this environment."
        : "External Lift submit is still disabled in Pathfinder.",
      suggested_action: externalLiftSubmitEnabled
        ? undefined
        : "Enable the explicit submit gate only after credentials and response handling are approved.",
      action_key: externalLiftSubmitEnabled ? undefined : "target-health"
    }
  ];
  const blockingCount = items.filter((item) => item.blocking).length;
  const canSubmit = blockingCount === 0;

  return {
    can_submit: canSubmit,
    external_submit_enabled: externalLiftSubmitEnabled,
    live_transport_enabled: liftSubmitTransportMode !== "dry_run",
    live_customer_submit_allowed: liveCustomerSubmitAllowed,
    summary: canSubmit
      ? "Certified for external Lift submit."
      : `${blockingCount} submit certification item${blockingCount === 1 ? "" : "s"} blocking external submit.`,
    items
  };
}

function createSubmitAttempt(args: {
  job: ProcessingJobPreview;
  idempotencyKey: string;
  state: SubmitAttemptStatus;
  blockingItems: SubmitCertificationItem[];
  message: string;
  certification?: SubmitCertification;
  response?: SubmitAttempt["response"];
  submitRequestMasked?: ProcessingJobPreview["submit_request_masked"];
  attemptId?: string;
  requestFingerprint?: string;
  documentPreflight?: SubmitAttempt["document_preflight"];
}): SubmitAttempt {
  const timestamp = new Date().toISOString();
  const certification =
    args.certification ??
    args.job.submit_certification ??
    ({
      can_submit: false,
      external_submit_enabled: externalLiftSubmitEnabled,
      live_transport_enabled: liftSubmitTransportMode !== "dry_run",
      live_customer_submit_allowed: liveCustomerSubmitAllowed,
      summary: "Preview job has no submit certification.",
      items: []
    } satisfies SubmitCertification);

  return {
    attempt_id:
      args.attemptId ??
      `submit_${timestamp.replace(/[-:.TZ]/g, "").slice(0, 14)}_${Math.random().toString(36).slice(2, 8)}`,
    idempotency_key: args.idempotencyKey,
    customer_id: args.job.customer_id,
    customer_name: args.job.customer_name,
    job_id: args.job.job_id,
    output_route_id: args.job.output_route_id,
    output_route_name: args.job.output_route_name,
    submit_profile_id: args.job.submit_profile_id,
    submit_profile_name: args.job.submit_profile_name,
    submit_mode: args.job.submit_mode,
    sandbox: args.job.sandbox,
    state: args.state,
    transport_mode: liftSubmitTransportMode,
    external_submit_enabled: externalLiftSubmitEnabled,
    request_fingerprint: args.requestFingerprint,
    document_preflight: args.documentPreflight,
    endpoint_url: (args.submitRequestMasked ?? args.job.submit_request_masked).endpoint_url,
    ext_id: (args.submitRequestMasked ?? args.job.submit_request_masked).headers.Ext_ID,
    company_id: (args.submitRequestMasked ?? args.job.submit_request_masked).headers.Company,
    submit_request_masked: args.submitRequestMasked ?? args.job.submit_request_masked,
    certification,
    blocking_items: args.blockingItems,
    response: args.response ?? {
      status: "not_sent",
      http_status: null,
      lift_order_id: null,
      message: args.message,
      raw_body: null,
      received_at: timestamp
    },
    created_at: timestamp,
    updated_at: timestamp
  };
}

async function fetchLiftCustomerDirectory(): Promise<LiftCustomerDirectory> {
  const response = await fetch(liftCustomerListEndpoint, {
    headers: { Accept: "text/csv,*/*" },
    signal: AbortSignal.timeout(10000)
  });

  if (!response.ok) {
    throw new Error(`Lift customer import failed with HTTP ${response.status}.`);
  }

  const csv = await response.text();
  const customers = parseLiftCustomerCsv(csv);
  let warning: string | undefined;
  let enrichedCustomers = customers;

  try {
    const statusResponse = await fetch(liftCustomerStatusEndpoint, {
      headers: { Accept: "application/json,*/*" },
      signal: AbortSignal.timeout(10000)
    });

    if (!statusResponse.ok) {
      throw new Error(`Lift customer status import failed with HTTP ${statusResponse.status}.`);
    }

    const statusPayload = await statusResponse.json();
    enrichedCustomers = enrichLiftCustomers(customers, parseLiftCustomerStatusJson(statusPayload));
  } catch (error) {
    warning = error instanceof Error ? error.message : "Lift customer status import failed.";
  }

  return {
    customers: enrichedCustomers,
    source: "lift-endpoint",
    endpoint_url: liftCustomerListEndpoint,
    status_endpoint_url: liftCustomerStatusEndpoint,
    loaded_at: new Date().toISOString(),
    warning
  };
}

function firebaseAdminAuth() {
  if (!getApps().length) {
    const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    initializeApp({
      credential: serviceAccountJson ? cert(JSON.parse(serviceAccountJson) as Record<string, string>) : applicationDefault(),
      projectId: process.env.FIREBASE_PROJECT_ID
    });
  }
  return getAuth();
}

function bearerToken(req: Request) {
  const authorization = req.header("authorization") ?? "";
  const [scheme, token] = authorization.split(" ");
  return scheme?.toLowerCase() === "bearer" && token ? token : null;
}

async function requirePathfinderAuth(req: Request, res: Response, next: NextFunction) {
  if (!requireFirebaseAuth) {
    next();
    return;
  }

  const token = bearerToken(req);
  if (!token) {
    res.status(401).json({ error: "Missing Firebase bearer token." });
    return;
  }

  try {
    const decoded = await firebaseAdminAuth().verifyIdToken(token);
    const email = decoded.email?.toLowerCase() ?? "";
    const domain = email.includes("@") ? email.split("@").pop() ?? "" : "";

    if (!domain || !allowedEmailDomains.includes(domain)) {
      res.status(403).json({ error: "This Google account is not allowed to access Pathfinder." });
      return;
    }

    res.locals.authUser = {
      uid: decoded.uid,
      email,
      domain
    };
    next();
  } catch (error) {
    res.status(401).json({
      error: error instanceof Error ? `Invalid Firebase token: ${error.message}` : "Invalid Firebase token."
    });
  }
}

app.get("/health", (_req, res) => {
  const persistence = getPathfinderPersistenceRuntimeConfig();
  let email: Record<string, unknown>;

  try {
    const emailConfig = getEmailRuntimeConfig();
    email = {
      mode: emailConfig.mode,
      ses_region: emailConfig.sesRegion,
      configuration_set_present: Boolean(emailConfig.sesConfigurationSet),
      global_status_access_domains_configured: globallyAllowedStatusAccessDomains().size,
      from_domain: emailConfig.from.includes("@") ? emailConfig.from.split("@").pop()?.replace(">", "") ?? null : null,
      status_reply_to_domain: emailConfig.statusReplyTo.includes("@")
        ? emailConfig.statusReplyTo.split("@").pop() ?? null
        : null
    };
  } catch (error) {
    email = {
      error: error instanceof Error ? error.message : "Email runtime configuration is invalid."
    };
  }

  res.json({
    ok: true,
    service: "pathfinder-api",
    version: "0.1.0",
    persistence,
    email
  });
});

app.get("/public/status/email-capability", (_req, res) => {
  const config = getEmailRuntimeConfig();
  const available = config.mode === "ses";
  res.set("Cache-Control", "public, max-age=60");
  res.json({
    available,
    order_identifier: "Lift order number",
    contact_email: config.statusReplyTo,
    message: available
      ? "Secure status links can be delivered by email."
      : "Email delivery is temporarily unavailable. Contact Vornan for a new status link."
  });
});

app.post("/public/status/:token/proof-view", async (req, res) => {
  res.set("Cache-Control", "no-store");
  // Bearer must be explicit; never rely on ambient cookies for this operation.
  if (req.get("origin") !== "https://status.vornan.co" || !req.is("application/json")) {
    res.status(403).json({error:"Proof viewing access is unavailable."}); return;
  }
  if (isPublicStatusRequestRateLimited(req, hashStatusToken(req.params.token), [String(req.body?.order_number ?? "")])) {
    res.status(429).json({error:"Please wait before opening Proof again."}); return;
  }
  try { res.status(201).json(await createStatusProofView(req.params.token,req.body?.order_number)); }
  catch { res.status(403).json({error:"Proof viewing access is unavailable. Please contact Vornan."}); }
});

app.get("/public/status/:token", async (req, res) => {
  try {
    const lookup = await activePublicStatusToken(req.params.token);
    if ("error" in lookup) {
      res.status(lookup.status).json({
        error: lookup.error,
        ...(lookup.recovery_order_numbers?.length
          ? { order_numbers: lookup.recovery_order_numbers }
          : {})
      });
      return;
    }

    const snapshots = (
      await Promise.all(lookup.orders.map(async (order) => {
        const snapshot = await getPublicOrderStatusSnapshot(order.order_key);
        if (!snapshot) return null;
        try {
          const customer = await findLiftCustomer(order.customer_id);
          const workspace = await getOrCreateWorkspace(customer);
          return applyPublicProofVisibility(snapshot, workspace.status_access_policy.proof_visibility, {
            verified_handoff_customer_id: String(order.customer_id), proof_workspace: workspace, proof_customer_id: String(order.customer_id)
          });
        } catch {
          return applyPublicProofVisibility(snapshot, "off");
        }
      }))
    ).filter((snapshot): snapshot is PublicOrderStatusSnapshot => snapshot != null);

    if (!snapshots.length) {
      res.status(404).json({ error: "Order status snapshots were not found." });
      return;
    }

    res.set("Cache-Control", "private, no-store, max-age=0");
    res.set("Pragma", "no-cache");
    res.json({
      snapshot: snapshots[0],
      snapshots,
      link: {
        status: lookup.tokenRecord.status,
        expires_at: lookup.tokenRecord.expires_at,
        order_count: snapshots.length
      }
    });
  } catch {
    res.status(500).json({
      error: "This status link could not be opened right now. Please try again shortly."
    });
  }
});

app.post("/public/status/:token/refresh", async (req, res) => {
  try {
    const lookup = await activePublicStatusToken(req.params.token);
    if ("error" in lookup) {
      res.status(lookup.status).json({
        error: lookup.error,
        ...(lookup.recovery_order_numbers?.length
          ? { order_numbers: lookup.recovery_order_numbers }
          : {})
      });
      return;
    }

    const refreshResults = (
      await Promise.all(lookup.orders.map((order) => refreshPublicStatusOrder(order)))
    ).filter((result): result is NonNullable<typeof result> => result != null);
    const snapshots = refreshResults.map((result) => {
      const snapshot = result.snapshot;
      const binding = lookup.orders.find(order => order.order_key === snapshot.order_key && order.order_number === snapshot.order_number);
      if (!snapshot.proof_summary) return snapshot;
      return {...snapshot, proof_summary: {...snapshot.proof_summary, review_url: statusHandoffUrl({
        enabled: process.env.PATHFINDER_PROOF_STATUS_HANDOFF_LTL_DEMO === "true",
        customerId: binding?.customer_id ?? "", orderNumber:snapshot.order_number,
        pending:snapshot.proof_summary.pending, reviewRequired:snapshot.proof_summary.review_required,
        healthy:snapshot.proof_summary.health === "active",cancelled:snapshot.lifecycle?.state === "cancelled",
        visibility:snapshot.proof_visibility ?? "off"
      })}};
    });

    if (!snapshots.length) {
      res.status(404).json({ error: "Order status snapshots were not found." });
      return;
    }

    res.set("Cache-Control", "private, no-store, max-age=0");
    res.set("Pragma", "no-cache");
    res.json({
      snapshot: snapshots[0],
      snapshots,
      refresh: summarizePublicStatusRefresh(refreshResults, publicStatusPollAfterSeconds),
      link: {
        status: lookup.tokenRecord.status,
        expires_at: lookup.tokenRecord.expires_at,
        order_count: snapshots.length
      }
    });
  } catch {
    res.status(500).json({
      error: "Current order updates are temporarily unavailable. The last confirmed update remains available."
    });
  }
});

function inlineProofFilename(value: string) {
  const safe = value.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^\.+/, "").slice(0, 180);
  return safe || "proof-file";
}

app.get("/public/status/:token/proof-asset", async (req, res) => {
  const startedAt = Date.now();
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  try {
    const lookup = await activePublicStatusToken(req.params.token);
    if ("error" in lookup) {
      res.status(lookup.status).json({ error: lookup.error });
      return;
    }

    const orderNumber = valueAsString(req.query.order_number).toUpperCase();
    const lineNumber = valueAsString(req.query.line_number);
    const filename = valueAsString(req.query.filename);
    const binding = lookup.orders.find((order) => order.order_number === orderNumber);
    if (!binding || !lineNumber || !filename) {
      res.status(404).json({ error: "Proof asset was not found for this status link." });
      return;
    }

    const snapshot = await getPublicOrderStatusSnapshot(binding.order_key);
    const identity = boundStatusProofIdentity(snapshot, binding, {
      lineNumber, filename, createdTs: valueAsString(req.query.created_ts)
    });
    if (!identity) {
      res.status(404).json({ error: "Proof asset was not found for this status link." });
      return;
    }
    const customer = await findLiftCustomer(binding.customer_id);
    const [workspace, job] = await Promise.all([getOrCreateWorkspace(customer), getJob(customer, binding.job_id)]);
    const route = workspace.status_access_policy.proof_visibility !== "off" && job
      ? workspace.output_routes.find((candidate) => candidate.output_route_id === job.output_route_id)
      : null;
    const target = route ? ((await getTarget(route.target_id, false)) as TargetConfig | null) : null;
    if (!route || !target || !route.proof_report_url) {
      res.status(404).json({ error: "Proof asset is unavailable." });
      return;
    }

    const proofReport = await publicProofAssetReportCache.read(
      JSON.stringify([binding.customer_id, target.target_id, route.output_route_id, binding.order_number, identity.orderLineId]),
      async () => {
        const report = await fetchLiftProofReport({
          target, route, orderNumber: binding.order_number, orderLineId: identity.orderLineId
        });
        if (!report.ok) throw new Error("proof_report_unavailable");
        return report;
      }
    );
    const proof = matchingStatusProof(proofReport.proofs, identity);
    const assetUrl = publicStatusProofAssetCandidates(proof ?? {}, req.query.asset_kind)
      .map(allowedLiftProofAssetUrl)
      .find((candidate): candidate is URL => candidate != null) ?? null;
    if (!assetUrl) {
      res.status(404).json({ error: "Current high-resolution proof is unavailable." });
      return;
    }

    res.setHeader("Cache-Control", "private, no-store, max-age=0");
    res.setHeader("Content-Disposition", `inline; filename="${inlineProofFilename(assetUrl.pathname.split("/").pop() ?? filename)}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.redirect(302, assetUrl.toString());
  } catch (error) {
    console.info(JSON.stringify({ event: "public_status_proof_asset_failed",
      reason: error instanceof StatusProofBusyError ? "busy" : statusReadFailureOutcome(error),
      duration_ms: Date.now() - startedAt }));
    if (!res.headersSent) {
      res.setHeader("Retry-After", "2");
      res.status(error instanceof StatusProofBusyError ? 503 : 502).json({ error: "Current proof could not be loaded. Please retry shortly." });
    } else {
      res.end();
    }
  }
});

async function handlePublicStatusLinkRequest(req: Request, res: Response) {
  const acceptedResponse = {
    status: "accepted",
    message: "If we can match this request, we will send a secure order status link."
  };

  try {
    if (getEmailRuntimeConfig().mode !== "ses") {
      res.status(503).json({
        error: "Email delivery is temporarily unavailable. Contact Vornan for a new status link."
      });
      return;
    }

    const orderNumbers = requestedPublicStatusOrderNumbers(req.body);
    const email = valueAsString(req.body?.email).toLowerCase();

    if (
      !orderNumbers.length ||
      orderNumbers.length > maxPublicStatusOrdersPerRequest ||
      !email ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ) {
      res.status(400).json({
        error: `Enter one to ${maxPublicStatusOrdersPerRequest} order numbers and a valid email address.`
      });
      return;
    }

    if (isPublicStatusRequestRateLimited(req, email, orderNumbers)) {
      res.status(202).json(acceptedResponse);
      return;
    }

    const matches = await findPathfinderJobsByOrderNumbers(orderNumbers);
    const permittedMatches = matches.filter((match) => canSendPublicStatusLinkToEmail(match.workspace, match.job, email));
    let debugStatusUrl: string | undefined;

    if (permittedMatches.length) {
      const link = await createPublicStatusLinkForJobs({
        orders: permittedMatches.map((match) => ({ customer: match.customer, jobId: match.job.job_id })),
        createdByEmail: email,
        requestedEmail: email
      });

      if (!("error" in link)) {
        try {
          const delivery = await sendPublicStatusLinkEmail({
            email,
            orderNumbers: link.snapshots.map((snapshot) => snapshot.order_number),
            customerNames: link.snapshots.map((snapshot) => snapshot.customer.submit_customer_name),
            statusUrl: link.status_url,
            expiresAt: link.expires_at
          });
          await persistOrderStatusToken({
            ...link.token_record,
            email_delivery: {
              mode: delivery.mode,
              status: delivery.status === "sent" ? "Sent" : "Logged",
              provider_message_id: delivery.provider_message_id ?? null,
              error: null,
              updated_at: new Date().toISOString()
            },
            updated_at: new Date().toISOString()
          });
        } catch (error) {
          await persistOrderStatusToken({
            ...link.token_record,
            email_delivery: {
              mode: link.token_record.email_delivery?.mode ?? getEmailRuntimeConfig().mode,
              status: "Failed",
              provider_message_id: null,
              error: error instanceof Error ? error.message : "Status email delivery failed.",
              updated_at: new Date().toISOString()
            },
            updated_at: new Date().toISOString()
          });
          throw error;
        }
        debugStatusUrl = publicStatusReturnLink ? link.status_url : undefined;
      }
    }

    if (matches.length > permittedMatches.length) {
      console.info("[pathfinder-status-link-rejected]", {
        rejected_order_count: matches.length - permittedMatches.length,
        order_number_hashes: orderNumbers.map(hashPublicLogValue),
        requested_email: maskEmailAddress(email),
        reason: "email_not_associated_with_order"
      });
    }

    res.status(202).json({
      ...acceptedResponse,
      debug_status_url: debugStatusUrl
    });
  } catch (error) {
    console.error("[pathfinder-status-link-error]", {
      error: error instanceof Error ? error.message : "Order status request failed."
    });
    res.status(202).json(acceptedResponse);
  }
}

app.post("/public/status/request-link", async (req, res) => {
  await withPathfinderStoreReadScope(() => handlePublicStatusLinkRequest(req, res));
});

app.get("/public/intake/:publicKey", async (req, res) => {
  try {
    const intake = await getPublicIntakeMethodByKey(req.params.publicKey);
    if (!intake) {
      res.status(404).json({ error: "This order page is unavailable." });
      return;
    }
    const { customer, method } = intake;
    if (method.public_intake.require_email_verification && !publicIntakeEmailVerificationOperational()) {
      res.status(503).json({ error: "This order page is temporarily unavailable." });
      return;
    }
    res.json({
      customer_name: customer.customer_name,
      method_name: method.name,
      headline: method.public_intake.headline,
      instructions: method.public_intake.instructions,
      require_email: method.public_intake.require_email,
      email_verification_required: method.public_intake.require_email_verification,
      max_order_rows: method.public_intake.max_order_rows,
      accepted_file_types: [".xlsx", ".xls", ".csv"],
      expected_columns: (method.source_config.detected_schema?.columns ?? []).slice(0, 50)
    });
  } catch (error) {
    console.error("[pathfinder-public-intake-config-error]", {
      public_key_hash: hashPublicLogValue(req.params.publicKey),
      error: error instanceof Error ? error.message : "Public intake configuration failed."
    });
    res.status(500).json({ error: "This order page is temporarily unavailable." });
  }
});

app.post("/public/intake/:publicKey/email-verification/request", async (req, res) => {
  try {
    const intake = await getPublicIntakeMethodByKey(req.params.publicKey);
    if (!intake) {
      res.status(404).json({ error: "This order page is unavailable." });
      return;
    }
    if (!intake.method.public_intake.require_email_verification) {
      res.status(400).json({ error: "Email verification is not required for this order page." });
      return;
    }
    if (!publicIntakeEmailVerificationOperational()) {
      res.status(503).json({ error: "Email verification is temporarily unavailable." });
      return;
    }

    const email = normalizeEmail(req.body?.email);
    if (!publicIntakeEmailAllowed(intake.method.public_intake, email)) {
      res.status(400).json({ error: "Enter an approved work email address." });
      return;
    }
    if (isPublicIntakeEmailVerificationRateLimited(req, req.params.publicKey, email)) {
      res.status(429).json({ error: "Too many verification requests. Wait a few minutes and try again." });
      return;
    }

    const challengeId = randomBytes(24).toString("base64url");
    const code = String(randomInt(100000, 1000000));
    const now = new Date();
    const expiresAt = new Date(now.getTime() + publicIntakeEmailVerificationTtlMs);
    let record: PublicIntakeEmailVerificationRecord = {
      token_hash: publicIntakeEmailVerificationKey(challengeId),
      public_key_hash: publicIntakeSecretHash("public-key", req.params.publicKey),
      email_hash: publicIntakeSecretHash("email", email),
      email_masked: maskEmailAddress(email),
      code_hash: publicIntakeSecretHash("code", `${challengeId}:${code}`),
      verification_token_hash: null,
      status: "Pending",
      attempts: 0,
      created_at: now.toISOString(),
      updated_at: now.toISOString(),
      expires_at: expiresAt.toISOString(),
      expires_at_epoch: Math.floor(expiresAt.getTime() / 1000),
      verified_at: null,
      consumed_at: null,
      delivery_mode: getEmailRuntimeConfig().mode,
      delivery_status: "Pending",
      provider_message_id: null
    };
    await persistPublicIntakeEmailVerification(record);

    try {
      const result = await sendTransactionalEmail(
        buildPublicIntakeVerificationEmail({
          to: email,
          code,
          expiresAt: expiresAt.toISOString(),
          customerName: intake.customer.customer_name
        })
      );
      record = {
        ...record,
        delivery_status: result.status === "sent" ? "Sent" : "Logged",
        provider_message_id: result.provider_message_id ?? null,
        updated_at: new Date().toISOString()
      };
      await persistPublicIntakeEmailVerification(record);
    } catch (error) {
      await persistPublicIntakeEmailVerification({
        ...record,
        delivery_status: "Failed",
        updated_at: new Date().toISOString()
      });
      throw error;
    }

    res.status(202).json({
      status: "code_sent",
      challenge_id: challengeId,
      email_masked: record.email_masked,
      expires_at: record.expires_at,
      debug_code: publicIntakeEmailVerificationDebugAvailable() ? code : undefined
    });
  } catch (error) {
    console.error("[pathfinder-public-intake-email-request-error]", {
      public_key_hash: hashPublicLogValue(req.params.publicKey),
      error: error instanceof Error ? error.message : "Verification email request failed."
    });
    res.status(503).json({ error: "The verification code could not be sent. Try again shortly." });
  }
});

app.post("/public/intake/:publicKey/email-verification/confirm", async (req, res) => {
  try {
    const intake = await getPublicIntakeMethodByKey(req.params.publicKey);
    if (!intake) {
      res.status(404).json({ error: "This order page is unavailable." });
      return;
    }
    if (!intake.method.public_intake.require_email_verification || !publicIntakeEmailVerificationOperational()) {
      res.status(503).json({ error: "Email verification is temporarily unavailable." });
      return;
    }
    const email = normalizeEmail(req.body?.email);
    const challengeId = valueAsString(req.body?.challenge_id).trim();
    const code = valueAsString(req.body?.code).trim();
    if (!publicIntakeEmailAllowed(intake.method.public_intake, email) || !challengeId || !/^\d{6}$/.test(code)) {
      res.status(400).json({ error: "The verification code is invalid or expired." });
      return;
    }

    const record = await getPublicIntakeEmailVerification(publicIntakeEmailVerificationKey(challengeId));
    const now = new Date();
    const validContext =
      record &&
      record.public_key_hash === publicIntakeSecretHash("public-key", req.params.publicKey) &&
      record.email_hash === publicIntakeSecretHash("email", email);
    const expired = !record || record.expires_at_epoch <= Math.floor(now.getTime() / 1000);
    const exhausted = Boolean(record && record.attempts >= publicIntakeEmailVerificationMaxAttempts);
    if (!record || !validContext || expired || exhausted || record.status !== "Pending") {
      if (record && (expired || exhausted) && record.status !== "Expired") {
        await persistPublicIntakeEmailVerification({ ...record, status: "Expired", updated_at: now.toISOString() });
      }
      res.status(400).json({ error: "The verification code is invalid or expired." });
      return;
    }

    if (record.code_hash !== publicIntakeSecretHash("code", `${challengeId}:${code}`)) {
      const attempts = record.attempts + 1;
      await persistPublicIntakeEmailVerification({
        ...record,
        attempts,
        status: attempts >= publicIntakeEmailVerificationMaxAttempts ? "Expired" : "Pending",
        updated_at: now.toISOString()
      });
      res.status(400).json({ error: "The verification code is invalid or expired." });
      return;
    }

    const verificationToken = randomBytes(32).toString("base64url");
    await persistPublicIntakeEmailVerification({
      ...record,
      verification_token_hash: publicIntakeSecretHash("verification-token", verificationToken),
      status: "Verified",
      verified_at: now.toISOString(),
      updated_at: now.toISOString()
    });
    res.json({
      status: "verified",
      challenge_id: challengeId,
      verification_token: verificationToken,
      expires_at: record.expires_at
    });
  } catch (error) {
    console.error("[pathfinder-public-intake-email-confirm-error]", {
      public_key_hash: hashPublicLogValue(req.params.publicKey),
      error: error instanceof Error ? error.message : "Verification confirmation failed."
    });
    res.status(500).json({ error: "Email verification could not be completed." });
  }
});

app.post("/public/intake/:publicKey/preview", async (req, res) => {
  try {
    const intake = await getPublicIntakeMethodByKey(req.params.publicKey);
    if (!intake) {
      res.status(404).json({ error: "This order page is unavailable." });
      return;
    }
    const email = normalizeEmail(req.body?.email);
    if (!publicIntakeEmailAllowed(intake.method.public_intake, email)) {
      res.status(400).json({ error: "Enter an approved work email address." });
      return;
    }
    await verifiedPublicIntakeEmailRecord(
      intake.method.public_intake,
      req.params.publicKey,
      email,
      req.body as Record<string, unknown>
    );
    if (isPublicIntakeRateLimited(req, req.params.publicKey, email)) {
      res.status(429).json({ error: "Too many requests. Wait a few minutes and try again." });
      return;
    }

    const preview = await buildPublicIntakePreview(intake, req.body as Record<string, unknown>);
    res.json(preview.response);
  } catch (error) {
    res.status(400).json({
      error: error instanceof Error ? error.message : "The order source could not be previewed."
    });
  }
});

app.post("/public/intake/:publicKey/submit", async (req, res) => {
  try {
    const intake = await getPublicIntakeMethodByKey(req.params.publicKey);
    if (!intake) {
      res.status(404).json({ error: "This order page is unavailable." });
      return;
    }
    const email = normalizeEmail(req.body?.email);
    if (!publicIntakeEmailAllowed(intake.method.public_intake, email)) {
      res.status(400).json({ error: "Enter an approved work email address." });
      return;
    }
    const emailVerification = await verifiedPublicIntakeEmailRecord(
      intake.method.public_intake,
      req.params.publicKey,
      email,
      req.body as Record<string, unknown>
    );
    if (isPublicIntakeRateLimited(req, req.params.publicKey, email)) {
      res.status(429).json({ error: "Too many requests. Wait a few minutes and try again." });
      return;
    }

    const preview = await buildPublicIntakePreview(intake, req.body as Record<string, unknown>);
    const outputRoute =
      intake.workspace.output_routes.find((route) => route.output_route_id === intake.method.output_route_id) ??
      intake.workspace.output_routes.find((route) => route.output_route_id === intake.workspace.primary_output_route_id) ??
      intake.workspace.output_routes[0];
    if (!outputRoute) {
      throw new Error("This order page is temporarily unavailable.");
    }
    const submitProfileId =
      intake.method.public_intake.submit_profile_id ??
      outputRoute.submit_profiles.find((profile) => profile.enabled && profile.mode === "live_customer")?.profile_id ??
      outputRoute.submit_profiles.find((profile) => profile.enabled)?.profile_id;
    if (emailVerification) {
      const consumed = await consumePublicIntakeEmailVerification(emailVerification);
      if (!consumed) {
        res.status(409).json({ error: "This email verification has already been used. Request a new code." });
        return;
      }
    }
    const result = await createPreviewJobForRequest(
      intake.customer.lift_customer_id,
      {
        source_grid: {
          columns: preview.parsed.columns,
          rows: preview.parsed.parsed_order_rows.map((row) => row.values)
        },
        source_sheets: preview.parsed.source_sheets,
        parsed_order_rows: preview.parsed.parsed_order_rows,
        reference_rows: preview.parsed.reference_rows,
        source_file_name: preview.sourceFileName,
        sheet_name: preview.parsed.sheetName,
        import_method_id: intake.method.import_method_id,
        submit_profile_id: submitProfileId
      },
      {
        channel: "customer_dropbox",
        submitted_by_email: email,
        submitted_at: new Date().toISOString()
      }
    );

    res.status(201).json({
      status: "received",
      message: "Your order file has been received for Vornan review.",
      reference: result.job.pathfinder_order_id,
      order_row_count: result.job.parsed_order_rows.length,
      review_required: result.job.state !== "Ready"
    });
  } catch (error) {
    console.error("[pathfinder-public-intake-submit-error]", {
      public_key_hash: hashPublicLogValue(req.params.publicKey),
      error: error instanceof Error ? error.message : "Public intake submission failed."
    });
    res.status(400).json({
      error: error instanceof Error ? error.message : "The order source could not be submitted."
    });
  }
});

function normalizedOAuthEndpoint(value: string, label: string) {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label} must be an absolute URL.`);
  }
  const localHost = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if ((parsed.protocol !== "https:" && !(localHost && parsed.protocol === "http:")) || parsed.username || parsed.password) {
    throw new Error(`${label} must use HTTPS, except for local development.`);
  }
  return parsed;
}

function wrikeOAuthAppRedirect(
  status: "connected" | "error",
  reason?: string,
  customerId?: string,
  connectionId?: string
) {
  const target = normalizedOAuthEndpoint(pathfinderAppBaseUrl, "Pathfinder app base URL");
  target.searchParams.set("wrike_oauth", status);
  if (reason) {
    target.searchParams.set("reason", reason);
  }
  if (customerId) {
    target.searchParams.set("wrike_customer_id", customerId);
  }
  if (connectionId) {
    target.searchParams.set("wrike_connection_id", connectionId);
  }
  return target.toString();
}

function wrikeOAuthStateHash(state: string) {
  return createHash("sha256").update(state).digest("hex");
}

function matchesWrikeOAuthState(state: string, expectedHash: string) {
  const actual = Buffer.from(wrikeOAuthStateHash(state), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

app.get("/oauth/wrike/callback", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const state = typeof req.query.state === "string" ? req.query.state : "";
  const code = typeof req.query.code === "string" ? req.query.code : "";
  const providerError = typeof req.query.error === "string" ? req.query.error : "";

  try {
    const connectionId = state.split(".", 1)[0] ?? "";
    const match = connectionId ? await findCustomerSourceConnectionById(connectionId) : null;
    if (!match || match.connection.provider !== "wrike") {
      res.redirect(303, wrikeOAuthAppRedirect("error", "invalid_state"));
      return;
    }
    const customerId = match.customer.lift_customer_id;
    const connectionSecrets = await readCustomerSourceConnectionSecrets(customerId, connectionId);
    const existing = connectionSecrets.wrike ?? {};
    const pending = existing.oauth_pending;
    if (!pending || !state || !matchesWrikeOAuthState(state, pending.state_hash)) {
      res.redirect(303, wrikeOAuthAppRedirect("error", "invalid_state", customerId, connectionId));
      return;
    }
    if (Date.parse(pending.expires_at) <= Date.now()) {
      await writeCustomerSourceConnectionSecrets(customerId, connectionId, {
        provider: "wrike",
        wrike: { ...existing, oauth_pending: undefined }
      });
      res.redirect(303, wrikeOAuthAppRedirect("error", "expired", customerId, connectionId));
      return;
    }

    const oauth = existing.oauth ?? {};
    const clientId = oauth.client_id?.trim() ?? "";
    const clientSecret = oauth.client_secret?.trim() ?? "";
    await writeCustomerSourceConnectionSecrets(customerId, connectionId, {
      provider: "wrike",
      wrike: { ...existing, oauth_pending: undefined }
    });

    if (providerError) {
      res.redirect(303, wrikeOAuthAppRedirect("error", "denied", customerId, connectionId));
      return;
    }
    if (!code || !clientId || !clientSecret) {
      res.redirect(303, wrikeOAuthAppRedirect("error", "incomplete", customerId, connectionId));
      return;
    }

    const result = await exchangeWrikeAuthorizationCode({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: pending.redirect_uri
    });
    await writeCustomerSourceConnectionSecrets(customerId, connectionId, {
      provider: "wrike",
      wrike: {
        oauth: result.credentials,
        health: {
          status: "Not tested",
          host: result.credentials.host,
          checked_at: null,
          identity_confirmed: false,
          message: "Wrike authorization is connected with read/write scope. Run the identity test before using writeback."
        }
      }
    });
    await updateCustomerSourceConnection(match.customer, connectionId, { status: "Active" });
    res.redirect(303, wrikeOAuthAppRedirect("connected", undefined, customerId, connectionId));
  } catch {
    res.redirect(303, wrikeOAuthAppRedirect("error", "exchange"));
  }
});

app.use("/api", requirePathfinderAuth);
app.use("/api", configuredCatalogRecordRouter(process.env));
app.use("/api", createIntakeDeliveryReviewRouter({
  enabled: process.env.PATHFINDER_ENABLE_INTAKE_DELIVERY_REVIEW === "true",
  customer_ids: (process.env.PATHFINDER_INTAKE_DELIVERY_REVIEW_CUSTOMER_IDS ?? "").split(",").map(value => value.trim()).filter(Boolean),
  operator_uids: (process.env.PATHFINDER_INTAKE_DELIVERY_REVIEW_OPERATOR_UIDS ?? "").split(",").map(value => value.trim()).filter(Boolean),
  reconcile: reconcileStoredIntakeDelivery
}));
app.use("/api", createIntakeExceptionsRouter({
  ...getIntakeVisibilityConfig(process.env),
  list: listIntakeAttemptsPage,
  listDeliveries: listIntakeDeliveriesPage
}));
app.use("/api/proof", createProofAdminRouter());
app.use("/api/operations", createOperationsRouter());

function preserveWrikeSecret(nextValue: unknown, existingValue: string | undefined) {
  if (typeof nextValue !== "string") {
    return existingValue ?? "";
  }
  const trimmed = nextValue.trim();
  if (!trimmed || /^\*+$/.test(trimmed) || trimmed === "••••••••") {
    return existingValue ?? "";
  }
  return trimmed.slice(0, 16_384);
}

function wrikeConnectionStatus(secrets: WrikeConnectorSecrets) {
  const oauth = secrets.oauth ?? {};
  const clientIdConfigured = Boolean(oauth.client_id?.trim());
  const clientSecretConfigured = Boolean(oauth.client_secret?.trim());
  const refreshTokenConfigured = Boolean(oauth.refresh_token?.trim());
  let host: string | null = null;
  try {
    host = oauth.host ? normalizeWrikeHost(oauth.host) : null;
  } catch {
    host = null;
  }

  return {
    configured: Boolean(clientIdConfigured && clientSecretConfigured && refreshTokenConfigured && host),
    oauth_connect_ready: Boolean(clientIdConfigured && clientSecretConfigured),
    oauth_redirect_uri: wrikeOAuthRedirectUri,
    authorization_pending: Boolean(
      secrets.oauth_pending && Date.parse(secrets.oauth_pending.expires_at) > Date.now()
    ),
    authorization_expires_at: secrets.oauth_pending?.expires_at ?? null,
    connection_test_enabled: wrikeConnectionTestEnabled,
    custom_field_discovery_enabled: wrikeCustomFieldDiscoveryEnabled,
    discovery_preview_enabled: wrikeDiscoveryPreviewEnabled,
    workbook_evidence_enabled: wrikeWorkbookEvidenceEnabled,
    evidence_preview_enabled: wrikeEvidencePreviewEnabled,
    manual_intake_enabled: wrikeManualIntakeEnabled,
    status_writeback_enabled:
      wrikeStatusWritebackEnabled || wrikeScheduledIntakeConfig.status_writeback_enabled,
    host,
    credentials: {
      client_id_configured: clientIdConfigured,
      client_secret_configured: clientSecretConfigured,
      refresh_token_configured: refreshTokenConfigured,
      access_token_cached: Boolean(oauth.access_token?.trim()),
      access_token_expires_at: oauth.access_token_expires_at ?? null
    },
    health: secrets.health ?? {
      status: "Not tested" as const,
      host,
      checked_at: null,
      identity_confirmed: false,
      message: "Save the Wrike app credentials, then authorize the read/write connection."
    },
    capabilities: {
      oauth_authorization: true,
      oauth_refresh: true,
      identity_check: true,
      requested_scope: "wsReadWrite",
      custom_field_metadata: wrikeCustomFieldDiscoveryEnabled,
      task_discovery: wrikeDiscoveryPreviewEnabled || wrikeWorkbookEvidenceEnabled,
      attachment_metadata: wrikeDiscoveryPreviewEnabled || wrikeWorkbookEvidenceEnabled,
      attachment_download: wrikeWorkbookEvidenceEnabled,
      source_evidence_persistence: wrikeWorkbookEvidenceEnabled,
      preview_job_creation: wrikeEvidencePreviewEnabled,
      manual_intake: wrikeManualIntakeEnabled,
      webhook: false,
      polling: wrikeScheduledIntakeConfig.enabled,
      wrike_writes:
        (wrikeStatusWritebackEnabled || wrikeScheduledIntakeConfig.status_writeback_enabled) &&
        oauth.scope === "wsReadWrite",
      lift_actions: wrikeScheduledIntakeConfig.lift_submit_enabled
    }
  };
}

async function customerSourceConnectionPayload(customerId: string, connection: CustomerSourceConnection) {
  const definition = getSourceConnectorDefinition(connection.provider);
  if (connection.provider !== "wrike") {
    return { ...connection, definition, provider_status: null };
  }
  const secrets = await readCustomerSourceConnectionSecrets(customerId, connection.connection_id);
  return {
    ...connection,
    definition,
    provider_status: wrikeConnectionStatus(secrets.wrike ?? {})
  };
}

app.get("/api/source-connector-definitions", (_req, res) => {
  res.json({ definitions: SOURCE_CONNECTOR_DEFINITIONS });
});

app.get("/api/customers/:liftCustomerId/source-connections", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const workspace = await getOrCreateWorkspace(customer);
    res.json({
      definitions: SOURCE_CONNECTOR_DEFINITIONS,
      connections: await Promise.all(
        workspace.source_connections.map((connection) =>
          customerSourceConnectionPayload(customer.lift_customer_id, connection)
        )
      )
    });
  } catch {
    res.status(500).json({ error: "Customer source connections could not be loaded." });
  }
});

app.post("/api/customers/:liftCustomerId/source-connections", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const provider = String(req.body?.provider ?? "") as SourceConnectorProvider;
    const definition = getSourceConnectorDefinition(provider);
    if (!definition) {
      res.status(400).json({ error: "Select a supported source connector." });
      return;
    }
    if (definition.availability !== "Available") {
      res.status(409).json({ error: `${definition.name} is planned but is not available yet.` });
      return;
    }
    const connection = await createCustomerSourceConnection(customer, {
      provider,
      name: typeof req.body?.name === "string" ? req.body.name : undefined,
      environment: req.body?.environment === "Sandbox" ? "Sandbox" : "Production"
    });
    res.status(201).json(await customerSourceConnectionPayload(customer.lift_customer_id, connection));
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Source connection could not be created." });
  }
});

app.put("/api/customers/:liftCustomerId/source-connections/:connectionId", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const current = await findCustomerSourceConnection(customer, req.params.connectionId);
    if (!current) {
      res.status(404).json({ error: "The selected source connection does not exist." });
      return;
    }
    const next = await updateCustomerSourceConnection(customer, current.connection_id, {
      name: typeof req.body?.name === "string" ? req.body.name : undefined,
      status: (["Draft", "Active", "Inactive"].includes(req.body?.status)
        ? req.body.status
        : current.status) as SourceConnectionStatus,
      environment: (req.body?.environment === "Sandbox" || req.body?.environment === "Production"
        ? req.body.environment
        : current.environment) as SourceConnectionEnvironment
    });

    if (current.provider === "wrike") {
      const connectionSecrets = await readCustomerSourceConnectionSecrets(customer.lift_customer_id, current.connection_id);
      const existing = connectionSecrets.wrike ?? {};
      const currentOauth = existing.oauth ?? {};
      const clientId = preserveWrikeSecret(req.body?.client_id, currentOauth.client_id);
      const clientSecret = preserveWrikeSecret(req.body?.client_secret, currentOauth.client_secret);
      const changed = clientId !== currentOauth.client_id || clientSecret !== currentOauth.client_secret;
      const oauth: WrikeOAuthCredentials = {
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: changed ? "" : currentOauth.refresh_token ?? "",
        host: changed ? "" : currentOauth.host ?? "",
        access_token: changed ? undefined : currentOauth.access_token,
        access_token_expires_at: changed ? undefined : currentOauth.access_token_expires_at,
        scope: changed ? undefined : currentOauth.scope
      };
      await writeCustomerSourceConnectionSecrets(customer.lift_customer_id, current.connection_id, {
        provider: "wrike",
        wrike: {
          oauth,
          oauth_pending: changed ? undefined : existing.oauth_pending,
          health: changed
            ? {
                status: "Not tested",
                host: null,
                checked_at: null,
                identity_confirmed: false,
                message: "App credentials changed. Authorize this customer connection before any identity test."
              }
            : existing.health
        }
      });
    }

    res.json(await customerSourceConnectionPayload(customer.lift_customer_id, next));
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Source connection could not be saved." });
  }
});

app.post("/api/customers/:liftCustomerId/source-connections/:connectionId/wrike/oauth/start", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const connection = await findCustomerSourceConnection(customer, req.params.connectionId);
    if (!connection || connection.provider !== "wrike") {
      res.status(404).json({ error: "The selected Wrike connection does not exist." });
      return;
    }
    const connectionSecrets = await readCustomerSourceConnectionSecrets(customer.lift_customer_id, connection.connection_id);
    const existing = connectionSecrets.wrike ?? {};
    const clientId = existing.oauth?.client_id?.trim() ?? "";
    const clientSecret = existing.oauth?.client_secret?.trim() ?? "";
    if (!clientId || !clientSecret) {
      res.status(400).json({ error: "Save the Wrike OAuth client ID and client secret before connecting Wrike." });
      return;
    }

    const redirectUri = normalizedOAuthEndpoint(wrikeOAuthRedirectUri, "Wrike OAuth redirect URI").toString();
    const state = `${connection.connection_id}.${randomBytes(32).toString("base64url")}`;
    const expiresAt = new Date(Date.now() + wrikeOAuthStateTtlMs).toISOString();
    await writeCustomerSourceConnectionSecrets(customer.lift_customer_id, connection.connection_id, {
      provider: "wrike",
      wrike: {
        ...existing,
        oauth_pending: { state_hash: wrikeOAuthStateHash(state), expires_at: expiresAt, redirect_uri: redirectUri }
      }
    });

    res.setHeader("Cache-Control", "no-store");
    res.json({
      authorization_url: buildWrikeAuthorizationUrl({ client_id: clientId, redirect_uri: redirectUri, state }),
      expires_at: expiresAt,
      redirect_uri: redirectUri,
      requested_scope: "wsReadWrite"
    });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Wrike authorization could not be started." });
  }
});

app.post("/api/customers/:liftCustomerId/source-connections/:connectionId/wrike/test", async (req, res) => {
  if (!wrikeConnectionTestEnabled) {
    res.status(423).json({ error: "Wrike connection testing is disabled at the API boundary." });
    return;
  }

  const customer = await findLiftCustomer(req.params.liftCustomerId);
  const connection = await findCustomerSourceConnection(customer, req.params.connectionId);
  if (!connection || connection.provider !== "wrike") {
    res.status(404).json({ error: "The selected Wrike connection does not exist." });
    return;
  }
  const connectionSecrets = await readCustomerSourceConnectionSecrets(customer.lift_customer_id, connection.connection_id);
  const existing = connectionSecrets.wrike ?? {};
  try {
    const oauth = existing.oauth as WrikeOAuthCredentials | undefined;
    if (!oauth) {
      throw new WrikeConnectionError("invalid_configuration", "Wrike OAuth credentials are not configured.");
    }
    const result = await checkWrikeOAuthConnection(oauth);
    const next: WrikeConnectorSecrets = {
      oauth: result.credentials,
      health: { ...result.health, message: "OAuth refresh and the authorized-user identity check succeeded." }
    };
    await writeCustomerSourceConnectionSecrets(customer.lift_customer_id, connection.connection_id, {
      provider: "wrike",
      wrike: next
    });
    res.json(await customerSourceConnectionPayload(customer.lift_customer_id, connection));
  } catch (error) {
    const message = error instanceof WrikeConnectionError ? error.message : "The Wrike connection check failed.";
    const failed: WrikeConnectorSecrets = {
      ...existing,
      oauth: error instanceof WrikeConnectionError && error.rotated_credentials ? error.rotated_credentials : existing.oauth,
      health: {
        status: "Error",
        host: error instanceof WrikeConnectionError && error.rotated_credentials
          ? error.rotated_credentials.host
          : existing.oauth?.host ?? null,
        checked_at: new Date().toISOString(),
        identity_confirmed: false,
        message
      }
    };
    await writeCustomerSourceConnectionSecrets(customer.lift_customer_id, connection.connection_id, {
      provider: "wrike",
      wrike: failed
    });
    res.status(error instanceof WrikeConnectionError && error.code === "invalid_configuration" ? 400 : 502).json({
      ...wrikeConnectionStatus(failed),
      error: message
    });
  }
});

const momentaraWrikeCustomFieldTitles = [
  "Contract Number",
  "LTL Artwork Folder URL",
  "LTL Exception",
  "Print Vendor"
] as const;

app.post(
  "/api/customers/:liftCustomerId/source-connections/:connectionId/wrike/custom-fields/discover",
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!wrikeCustomFieldDiscoveryEnabled) {
      res.status(423).json({
        error: "Wrike custom-field discovery is disabled at the API boundary."
      });
      return;
    }

    let customerId = "";
    let connectionId = "";
    let existing: WrikeConnectorSecrets = {};
    try {
      const customer = await findLiftCustomer(req.params.liftCustomerId);
      customerId = customer.lift_customer_id;
      const connection = await findCustomerSourceConnection(customer, req.params.connectionId);
      if (!connection || connection.provider !== "wrike") {
        res.status(404).json({ error: "The selected Wrike connection does not exist." });
        return;
      }
      connectionId = connection.connection_id;
      existing = (await readCustomerSourceConnectionSecrets(customerId, connectionId)).wrike ?? {};
      const oauth = existing.oauth as WrikeOAuthCredentials | undefined;
      if (!oauth) {
        throw new WrikeConnectionError(
          "invalid_configuration",
          "Wrike OAuth credentials are not configured."
        );
      }

      const result = await discoverWrikeCustomFields(
        oauth,
        [...momentaraWrikeCustomFieldTitles]
      );
      await writeCustomerSourceConnectionSecrets(customerId, connectionId, {
        provider: "wrike",
        wrike: { ...existing, oauth: result.credentials }
      });
      const { credentials: _credentials, ...publicResult } = result;
      res.json(publicResult);
    } catch (error) {
      if (
        customerId &&
        connectionId &&
        error instanceof WrikeConnectionError &&
        error.rotated_credentials
      ) {
        await writeCustomerSourceConnectionSecrets(customerId, connectionId, {
          provider: "wrike",
          wrike: { ...existing, oauth: error.rotated_credentials }
        });
      }
      const message =
        error instanceof WrikeConnectionError
          ? error.message
          : "Wrike custom-field metadata discovery failed.";
      res.status(
        error instanceof WrikeConnectionError && error.code === "invalid_configuration"
          ? 400
          : 502
      ).json({ error: message });
    }
  }
);

app.all(["/api/wrike/connection", "/api/wrike/oauth/start", "/api/wrike/connection/test"], (_req, res) => {
  res.status(410).json({ error: "Wrike is configured per customer in Customer Settings → Source Connections." });
});

class WrikeIntakeRequestError extends Error {
  constructor(
    readonly statusCode: number,
    message: string
  ) {
    super(message);
    this.name = "WrikeIntakeRequestError";
  }
}

async function captureWrikeWorkbookEvidenceForMethod(
  liftCustomerId: string,
  methodId: string,
  options: {
    requireActive?: boolean;
    expectedTaskId?: string;
    taskIdOverride?: string;
    triggerStatusIdOverride?: string;
    prequalifiedScope?: WrikePrequalifiedTaskScope;
  } = {}
) {
  let customerId = "";
  let connectionId = "";
  let existing: WrikeConnectorSecrets = {};
  try {
    const customer = await findLiftCustomer(liftCustomerId);
    customerId = customer.lift_customer_id;
    const workspace = await getOrCreateWorkspace(customer);
    const method = workspace.import_methods.find(
      (candidate) => candidate.import_method_id === methodId
    );
    if (!method) {
      throw new WrikeIntakeRequestError(404, "The selected Import Method does not exist.");
    }
    if (method.source !== "Wrike") {
      throw new WrikeIntakeRequestError(400, "The selected Import Method is not a Wrike source.");
    }
    if (options.requireActive && method.status !== "Active") {
      throw new WrikeIntakeRequestError(400, "Choose an active Wrike Import Method.");
    }

    const savedConfig = normalizeWrikeSourceConfig(method.source_config.wrike);
    const taskId = options.taskIdOverride?.trim() || savedConfig.approved_discovery_task_id;
    const config = {
      ...savedConfig,
      approved_discovery_task_id: taskId,
      trigger_status_id:
        options.triggerStatusIdOverride?.trim() || savedConfig.trigger_status_id
    };
    const readiness = getWrikeContractReadiness(config);
    if (
      readiness.status !== "Configured" ||
      !taskId ||
      !config.connection_id
    ) {
      throw new WrikeIntakeRequestError(
        400,
        "Save the customer Wrike connection, folder, intake-ready status, workbook rule, and approved task ID before capturing evidence."
      );
    }
    if (
      options.expectedTaskId &&
      taskId !== options.expectedTaskId
    ) {
      throw new WrikeIntakeRequestError(
        403,
        "The saved Import Method task is outside the approved Wrike rehearsal scope."
      );
    }
    connectionId = config.connection_id;
    const connection = await findCustomerSourceConnection(customer, connectionId);
    if (!connection || connection.provider !== "wrike") {
      throw new WrikeIntakeRequestError(
        400,
        "The Import Method's customer Wrike connection is not available."
      );
    }

    existing = (await readCustomerSourceConnectionSecrets(customerId, connectionId)).wrike ?? {};
    const oauth = existing.oauth as WrikeOAuthCredentials | undefined;
    if (!oauth) {
      throw new WrikeConnectionError("invalid_configuration", "Wrike OAuth credentials are not configured.");
    }

    const result = await fetchQualifiedWrikeWorkbookSources(oauth, config, {
      prequalified_scope: options.prequalifiedScope
    });
    if (options.expectedTaskId && result.task_id !== options.expectedTaskId) {
      throw new WrikeIntakeRequestError(
        409,
        "Wrike returned a task outside the approved rehearsal scope."
      );
    }
    await writeCustomerSourceConnectionSecrets(customerId, connectionId, {
      provider: "wrike",
      wrike: { ...existing, oauth: result.credentials }
    });
    const evidence = [];
    for (const workbook of result.workbooks) {
      evidence.push(
        await persistWrikeWorkbookEvidence({
          customer_id: customerId,
          import_method_id: method.import_method_id,
          connection_id: connectionId,
          workbook
        })
      );
    }
    const referenceProofEvidenceSet = [];
    for (const referenceProof of result.reference_proofs) {
      referenceProofEvidenceSet.push(
        await persistWrikeReferenceProofEvidence({
          customer_id: customerId,
          import_method_id: method.import_method_id,
          connection_id: connectionId,
          reference_proof: referenceProof
        })
      );
    }
    const referenceProofEvidence = referenceProofEvidenceSet.length === 1
      ? referenceProofEvidenceSet[0] ?? null
      : null;
    return {
      status: evidence.every((record) => record.storage_status === "Replayed") &&
        referenceProofEvidenceSet.every((record) => record.storage_status === "Replayed")
        ? "Replayed" as const
        : "Stored" as const,
      captured_at: new Date().toISOString(),
      task_id: result.task_id,
      order_context: result.order_context,
      evidence,
      reference_proof_evidence: referenceProofEvidence,
      reference_proof_evidence_set: referenceProofEvidenceSet,
      reference_proof_archive_file_name_template:
        config.reference_proof_intake.archive_file_name_template,
      capabilities: {
        source_evidence_persistence: true,
        preview_job_creation: wrikeEvidencePreviewEnabled,
        canonical_mapping: wrikeEvidencePreviewEnabled,
        polling: false,
        webhook: false,
        wrike_writes: false,
        lift_actions: false
      }
    };
  } catch (error) {
    if (customerId && connectionId && error instanceof WrikeConnectionError && error.rotated_credentials) {
      await writeCustomerSourceConnectionSecrets(customerId, connectionId, {
        provider: "wrike",
        wrike: { ...existing, oauth: error.rotated_credentials }
      });
    }
    throw error;
  }
}

function wrikeEvidenceCaptureErrorStatus(error: unknown) {
  return error instanceof WrikeOrderRehearsalError
    ? error.statusCode
    : error instanceof WrikeIntakeRequestError
    ? error.statusCode
    : error instanceof WrikeConnectionError && error.code === "invalid_configuration"
      ? 400
      : error instanceof WrikeSourceEvidenceError && error.code === "identity_conflict"
        ? 409
        : error instanceof WrikeConnectionError && (error.code === "attachment_validation_failed" || error.code === "artwork_folder_url_invalid")
          ? 409
          : 502;
}

function wrikeEvidenceCaptureErrorMessage(error: unknown) {
  return error instanceof WrikeOrderRehearsalError ||
    error instanceof WrikeIntakeRequestError ||
    error instanceof WrikeConnectionError ||
    error instanceof WrikeSourceEvidenceError
    ? error.message
    : "Wrike workbook evidence capture failed.";
}

function classifyWrikeManualIntakePreviewError(error: unknown): WrikeManualIntakeFailure {
  if (error instanceof JobStorageError) {
    return { failure_stage: "preview_creation", failure_code: error.code, reason_code: error.code };
  }
  if (error instanceof WrikeLiftDocumentPublicationError) {
    const failureCode = {
      disabled: "publication_disabled",
      invalid_configuration: "publication_configuration_invalid",
      manifest_read_failed: "manifest_read_failed",
      object_write_failed: "object_write_failed",
      object_head_failed: "object_head_failed",
      identity_conflict: "publication_identity_conflict",
      delivery_preflight_failed: "delivery_preflight_failed",
      manifest_write_failed: "manifest_write_failed"
    } as const;
    return {
      failure_stage: "document_publication",
      failure_code: failureCode[error.code]
    };
  }
  if (error instanceof WrikeSourceEvidenceError) {
    const failureCode = {
      invalid_evidence: "invalid_evidence",
      identity_conflict: "evidence_identity_conflict",
      not_found: "evidence_not_found",
      storage_failed: "evidence_storage_failed"
    } as const;
    return {
      failure_stage: "source_evidence",
      failure_code: failureCode[error.code]
    };
  }
  const diagnostic = wrikeManualIntakePreviewDiagnostic(error);
  console.warn(JSON.stringify({
    event: "wrike_manual_intake_preview_blocked",
    ...diagnostic
  }));
  return {
    failure_stage: "preview_creation",
    failure_code: "preview_failed",
    reason_code: diagnostic.error_code ?? diagnostic.error_name
  };
}

function wrikeLiftSourceEvidenceBinding(
  record: WrikeWorkbookEvidenceRecord
): WrikeLiftSourceEvidenceBinding {
  return {
    evidence_id: record.evidence_id,
    document_role: record.document_role,
    task_id: record.task_id,
    attachment_id: record.attachment_id,
    version_id: record.version_id,
    file_name: record.file_name,
    content_type: record.content_type,
    byte_size: record.byte_size,
    sha256: record.sha256
  };
}

function wrikeSourcePublicationSummary(
  publication: WrikeLiftDocumentPublication,
  sourceEvidenceIds?: string[]
) {
  return {
    document_role: publication.document_role,
    evidence_id: publication.evidence_id,
    publication_id: publication.publication_id,
    sha256: publication.source_sha256,
    object_version_id: publication.object_version_id,
    published_at: publication.published_at,
    expires_at: publication.expires_at,
    ...(sourceEvidenceIds?.length ? { source_evidence_ids: [...sourceEvidenceIds] } : {})
  };
}

function appendWrikeSourceOrderHistory(
  job: ProcessingJobPreview,
  args: {
    action: NonNullable<ProcessingJobPreview["source_order_history"]>[number]["action"];
    sourceEvidence: NonNullable<ProcessingJobPreview["source_evidence"]>;
    referenceProofEvidenceIds?: string[];
    message: string;
    impactAssessment?: WrikeSourceOrderImpactAssessment;
    createdAt?: string;
  }
) {
  const proofIds = [...(args.referenceProofEvidenceIds ?? [])].sort();
  const isSourceReview =
    args.action === "source_change_observed_after_transport" ||
    args.action === "source_change_assessed_no_impact";
  if (isSourceReview && hasRecordedWrikeSourceOrderReviewVersion(
    job.source_order_history,
    {
      source_evidence_id: args.sourceEvidence.evidence_id,
      import_method_fingerprint: args.sourceEvidence.import_method_fingerprint,
      reference_proof_evidence_ids: proofIds
    }
  )) {
    return job;
  }
  const eventId = `wsoh_${createHash("sha256")
    .update("pathfinder-wrike-source-order-history-v1\0")
    .update(job.customer_id)
    .update("\0")
    .update(job.import_method_id)
    .update("\0")
    .update(args.sourceEvidence.task_id)
    .update("\0")
    .update(args.action)
    .update("\0")
    .update(args.sourceEvidence.evidence_id)
    .update("\0")
    .update(args.sourceEvidence.import_method_fingerprint)
    .update("\0")
    .update(proofIds.join("\0"))
    .update(isSourceReview ? "\0source-review-version-v2" : "\0unassessed\0")
    .digest("hex")}`;
  const existing = job.source_order_history ?? [];
  if (existing.some((entry) => entry.event_id === eventId)) {
    return job;
  }
  return {
    ...job,
    source_order_history: [
      {
        event_id: eventId,
        action: args.action,
        created_at: args.createdAt ?? new Date().toISOString(),
        source_evidence_id: args.sourceEvidence.evidence_id,
        import_method_fingerprint: args.sourceEvidence.import_method_fingerprint,
        reference_proof_evidence_ids: proofIds,
        message: args.message,
        ...(args.impactAssessment ? { impact_assessment: args.impactAssessment } : {})
      },
      ...existing
    ].slice(0, 100)
  };
}

async function wrikeSourceOrderAnchorDisposition(
  customer: LiftCustomer,
  sourceJobs: ProcessingJobPreview[]
) {
  const anchor = selectWrikeSourceOrderAnchor(sourceJobs);
  const attemptsByJobId = new Map<string, Awaited<ReturnType<typeof listSubmitAttemptsForJob>>>();
  for (const job of sourceJobs) {
    attemptsByJobId.set(job.job_id, await listSubmitAttemptsForJob(customer, job.job_id));
  }
  return {
    anchor,
    possibleTransport: wrikeSourceOrderHasPossibleTransport(sourceJobs, attemptsByJobId)
  };
}

function sourceOrderJobProjection(jobs: ProcessingJobPreview[]) {
  return groupWrikeSourceOrders(jobs).map(({ source_order_key, anchor, related }) => {
    if (!wrikeSourceOrderKey(anchor)) return anchor;
    return {
      ...anchor,
      source_order_summary: {
        source_order_key,
        related_record_count: related.length,
        related_records: related.map((job) => ({
          job_id: job.job_id,
          pathfinder_order_id: job.pathfinder_order_id,
          state: job.state,
          target_order_number: job.target_order_number ?? null,
          source_evidence_id: job.source_evidence?.evidence_id ?? null,
          created_at: job.created_at,
          updated_at: job.updated_at
        }))
      }
    } satisfies ProcessingJobPreview;
  });
}

function jobOrderStatusKey(job: ProcessingJobPreview) {
  return job.target_order_number
    ? `${job.submit_customer_name}:${job.target_order_number}:${job.job_id}`
    : null;
}

function verifiedAssociationOrderStatus(job: ProcessingJobPreview) {
  const association = [...(job.target_order_association_history ?? [])]
    .filter((entry) => entry.order_number === job.target_order_number && entry.verification.order_status)
    .sort((first, second) => Date.parse(second.verification.fetched_at) - Date.parse(first.verification.fetched_at))[0];
  if (!association?.verification.order_status) return null;
  return {
    status: {
      label: association.verification.order_status,
      code: null,
      color: null,
      step: null
    } satisfies NonNullable<ProcessingJobPreview["target_order_status"]>,
    checked_at: association.verification.fetched_at
  };
}

async function sourceOrderJobProjectionWithStatus(jobs: ProcessingJobPreview[]) {
  const projected = sourceOrderJobProjection(jobs);
  const snapshots = await getPublicOrderStatusSnapshots(
    projected.flatMap((job) => {
      const orderKey = jobOrderStatusKey(job);
      return orderKey ? [orderKey] : [];
    })
  );
  const snapshotsByKey = new Map(snapshots.map((snapshot) => [snapshot.order_key, snapshot]));

  return projected.map((job) => {
    const orderKey = jobOrderStatusKey(job);
    const snapshot = orderKey ? snapshotsByKey.get(orderKey) : null;
    const verified = verifiedAssociationOrderStatus(job);
    const liftCreation = projectLiftCreation(job, snapshot?.live_order?.creation_date ?? null);
    return {
      ...job,
      target_order_status: snapshot?.order_status ?? verified?.status ?? null,
      target_order_status_checked_at:
        snapshot?.lookups.order?.fetched_at ?? snapshot?.refreshed_at ?? verified?.checked_at ?? null,
      target_order_created_at: liftCreation.value,
      target_order_created_precision: liftCreation.precision,
      target_order_created_source: liftCreation.source,
      last_activity_at: projectLastMeaningfulActivity(job)
    } satisfies ProcessingJobPreview;
  });
}

async function sourceOrderJobDetail(job: ProcessingJobPreview, jobs: ProcessingJobPreview[]) {
  return (await sourceOrderJobProjectionWithStatus(
    jobs.filter((candidate) => {
      const jobKey = wrikeSourceOrderKey(job);
      return jobKey
        ? wrikeSourceOrderKey(candidate) === jobKey
        : candidate.customer_id === job.customer_id && candidate.job_id === job.job_id;
    })
  )).find((candidate) => candidate.job_id === job.job_id) ?? job;
}

async function createWrikeEvidencePreviewForMethod(args: {
  liftCustomerId: string;
  methodId: string;
  evidenceId: string;
  extension: WrikeWorkbookExtension;
  orderContext?: {
    contract_number: string;
    artwork_folder_url: string | null;
    task_title?: string;
    root_folder_id?: string;
    campaign_folder_id?: string;
    campaign_name?: string;
    order_attachment_url?: string | null;
    reference_proof_url?: string | null;
  };
  sourceDocumentPublications?: ProcessingJobPreview["source_document_publications"];
  referenceProofEvidenceIds?: string[];
  expectedTaskId?: string;
}) {
  const customer = await findLiftCustomer(args.liftCustomerId);
  const workspace = await getOrCreateWorkspace(customer);
  const method = workspace.import_methods.find(
    (candidate) => candidate.import_method_id === args.methodId
  );
  if (!method) {
    throw new WrikeIntakeRequestError(404, "The selected Import Method does not exist.");
  }
  if (method.source !== "Wrike" || method.status !== "Active") {
    throw new WrikeIntakeRequestError(400, "Choose an active Wrike Import Method.");
  }
  const config = normalizeWrikeSourceConfig(method.source_config.wrike);
  if (!config.connection_id) {
    throw new WrikeIntakeRequestError(
      400,
      "The Import Method does not have a saved Wrike connection."
    );
  }
  const connection = await findCustomerSourceConnection(customer, config.connection_id);
  if (!connection || connection.provider !== "wrike") {
    throw new WrikeIntakeRequestError(
      400,
      "The Import Method's customer Wrike connection is unavailable."
    );
  }
  const outputRoute =
    workspace.output_routes.find((route) => route.output_route_id === method.output_route_id) ??
    workspace.output_routes.find((route) => route.output_route_id === workspace.primary_output_route_id) ??
    workspace.output_routes[0];
  if (!outputRoute || outputRoute.status !== "Active") {
    throw new WrikeIntakeRequestError(
      400,
      "The Import Method requires an active Output Route."
    );
  }

  const loaded = await loadWrikeWorkbookEvidence({
    customer_id: customer.lift_customer_id,
    import_method_id: method.import_method_id,
    connection_id: config.connection_id,
    evidence_id: args.evidenceId,
    extension: args.extension
  });
  if (args.expectedTaskId && loaded.record.task_id !== args.expectedTaskId) {
    throw new WrikeIntakeRequestError(
      403,
      "The stored evidence is outside the approved Wrike rehearsal task."
    );
  }
  const productMappings = await listProductMappings(customer);
  const fingerprint = wrikeEvidenceFingerprint(
    method,
    outputRoute,
    productMappings,
    args.orderContext
  );
  const sourceEvidence: NonNullable<ProcessingJobPreview["source_evidence"]> = {
    provider: "wrike",
    evidence_id: loaded.record.evidence_id,
    evidence_sha256: loaded.record.sha256,
    import_method_fingerprint: fingerprint,
    connection_id: loaded.record.connection_id,
    account_id: loaded.record.account_id,
    task_id: loaded.record.task_id,
    task_title: args.orderContext?.task_title ?? null,
    root_folder_id: args.orderContext?.root_folder_id ?? null,
    campaign_folder_id: args.orderContext?.campaign_folder_id ?? null,
    campaign_name: args.orderContext?.campaign_name ?? null,
    attachment_id: loaded.record.attachment_id,
    version_id: loaded.record.version_id,
    captured_at: loaded.record.stored_at
  };
  const sourceJobs = workspace.jobs.filter(
    (job) =>
      job.customer_id === customer.lift_customer_id &&
      job.import_method_id === method.import_method_id &&
      job.source_evidence?.provider === "wrike" &&
      job.source_evidence.account_id === loaded.record.account_id &&
      job.source_evidence.task_id === loaded.record.task_id
  );
  const priorJob = sourceJobs.find(
    (job) =>
      job.source_evidence!.evidence_id === loaded.record.evidence_id &&
      job.source_evidence!.evidence_sha256 === loaded.record.sha256 &&
      job.source_evidence!.import_method_fingerprint === fingerprint
  );
  if (priorJob) {
    const campaignChanged =
      Boolean(sourceEvidence.campaign_name) &&
      (priorJob.source_evidence?.campaign_folder_id !== sourceEvidence.campaign_folder_id ||
        priorJob.source_evidence?.campaign_name !== sourceEvidence.campaign_name);
    let replayedJob: ProcessingJobPreview = {
      ...priorJob,
      source_evidence: {
        ...priorJob.source_evidence!,
        task_title: sourceEvidence.task_title,
        root_folder_id: sourceEvidence.root_folder_id,
        campaign_folder_id: sourceEvidence.campaign_folder_id,
        campaign_name: sourceEvidence.campaign_name
      },
      source_order_last_seen_at: new Date().toISOString()
    };
    if (campaignChanged) {
      replayedJob = appendWrikeSourceOrderHistory(replayedJob, {
        action: "campaign_identity_captured",
        sourceEvidence,
        referenceProofEvidenceIds: args.referenceProofEvidenceIds,
        message: "Pathfinder matched this order to its Wrike campaign. No new job or Lift order was created."
      });
      replayedJob = await persistJobSnapshot(customer, replayedJob);
    }
    const target = (await getTarget(outputRoute.target_id, false)) as TargetConfig | null;
    return {
      preview_status: "Replayed" as const,
      job: replayedJob,
      source_evidence: replayedJob.source_evidence,
      workspace: {
        ...workspace,
        primary_target: target ? maskTargetConfig(target) : null
      }
    };
  }

  const sourceOrder = await wrikeSourceOrderAnchorDisposition(customer, sourceJobs);
  if (sourceOrder.anchor && sourceOrder.possibleTransport) {
    let impactAssessment: WrikeSourceOrderImpactAssessment;
    try {
      const parsed = await parseWorkbookArrayBuffer(
        loaded.bytes.buffer.slice(
          loaded.bytes.byteOffset,
          loaded.bytes.byteOffset + loaded.bytes.byteLength
        ) as ArrayBuffer,
        workbookParseOptions(method)
      );
      const orderRows = parsed.parsed_order_rows.filter((row) => row.row_type === "order");
      if (!orderRows.length) throw new Error("WrikeSourceImpactOrderRowsUnavailable");
      const dryRun = await createPreviewJobForRequest(
        customer.lift_customer_id,
        {
          source_grid: {
            columns: parsed.columns,
            rows: orderRows.map((row) => row.values)
          },
          source_sheets: parsed.source_sheets,
          parsed_order_rows: parsed.parsed_order_rows,
          reference_rows: parsed.reference_rows,
          incomplete_rows: parsed.incomplete_rows,
          source_file_name: loaded.record.file_name,
          sheet_name: parsed.sheetName,
          import_method_id: method.import_method_id
        },
        sourceOrder.anchor.public_intake,
        {
          sourceEvidence,
          referenceProofEvidenceIds: args.referenceProofEvidenceIds,
          wrikeOrderContext: args.orderContext,
          existingJob: sourceOrder.anchor,
          dryRun: true
        }
      );
      const baselineImpact = sourceOrder.anchor.source_order_impact ??
        buildWrikeSourceOrderImpact({
          payload: sourceOrder.anchor.lift_payload,
          workbook_sha256: sourceOrder.anchor.source_evidence?.evidence_sha256 ?? "",
          reference_proof_evidence_ids: (sourceOrder.anchor.source_document_publications ?? [])
            .filter((publication) => publication.document_role === "reference_proof")
            .flatMap((publication) => publication.source_evidence_ids ?? [publication.evidence_id])
        });
      impactAssessment = assessWrikeSourceOrderImpact(
        baselineImpact,
        dryRun.job.source_order_impact ?? null
      );
    } catch (error) {
      impactAssessment = assessWrikeSourceOrderImpact(
        sourceOrder.anchor.source_order_impact ?? null,
        null
      );
      console.warn(JSON.stringify({
        event: "source_order_change_assessment_failed",
        customer_id: customer.lift_customer_id,
        job_id: sourceOrder.anchor.job_id,
        source_task_id: sourceEvidence.task_id,
        reason_code: "impact_unavailable",
        failure_category: error instanceof Error ? error.name : "unknown"
      }));
    }
    const liftIdentity = valueAsString(sourceOrder.anchor.target_order_number).trim()
      ? `Lift order ${sourceOrder.anchor.target_order_number}`
      : "the possibly submitted Lift order";
    const impactMessage =
      impactAssessment.classification === "material"
        ? `Pathfinder found a Lift-impacting source difference after ${liftIdentity} was confirmed. Pathfinder did not change Lift or Wrike.`
        : impactAssessment.classification === "processing_only"
          ? "Pathfinder checked the source and found no Lift-impacting change. A technical processing difference was recorded; no action is needed."
          : `Pathfinder could not verify whether the latest source affects ${liftIdentity}. Pathfinder did not change Lift or Wrike.`;
    let protectedJob: ProcessingJobPreview = {
      ...sourceOrder.anchor,
      source_evidence: {
        ...sourceOrder.anchor.source_evidence!,
        task_title: sourceEvidence.task_title,
        root_folder_id: sourceEvidence.root_folder_id,
        campaign_folder_id: sourceEvidence.campaign_folder_id,
        campaign_name: sourceEvidence.campaign_name
      },
      source_order_last_seen_at: new Date().toISOString()
    };
    const sourceReviewHistoryCount = protectedJob.source_order_history?.length ?? 0;
    protectedJob = appendWrikeSourceOrderHistory(protectedJob, {
      action:
        impactAssessment.classification === "processing_only"
          ? "source_change_assessed_no_impact"
          : "source_change_observed_after_transport",
      sourceEvidence,
      referenceProofEvidenceIds: args.referenceProofEvidenceIds,
      impactAssessment,
      message: impactMessage
    });
    const sourceReviewEventOpened =
      (protectedJob.source_order_history?.length ?? 0) > sourceReviewHistoryCount;
    protectedJob = await persistJobSnapshot(customer, protectedJob);
    console.info(JSON.stringify({
      _aws: {
        Timestamp: Date.now(),
        CloudWatchMetrics: [{
          Namespace: "Pathfinder/WrikeSourceOrders",
          Dimensions: [["Service", "Operation", "Classification"]],
          Metrics: [
            { Name: "Assessment", Unit: "Count" },
            { Name: "MaterialReviewOpened", Unit: "Count" },
            { Name: "ReviewEventReused", Unit: "Count" },
            { Name: "ImpactUnavailable", Unit: "Count" }
          ]
        }]
      },
      event: "source_order_change_assessed",
      service: "pathfinder-api",
      operation: "source_order_impact_assessment",
      Service: "pathfinder-api",
      Operation: "source_order_impact_assessment",
      Classification: impactAssessment.classification,
      customer_id_hash: createHash("sha256").update(customer.lift_customer_id).digest("hex").slice(0, 16),
      job_id_hash: createHash("sha256").update(protectedJob.job_id).digest("hex").slice(0, 16),
      source_task_id_hash: createHash("sha256").update(sourceEvidence.task_id).digest("hex").slice(0, 16),
      classification: impactAssessment.classification,
      reason_codes: impactAssessment.reason_codes,
      header_changed: impactAssessment.header_changed,
      lines_changed: impactAssessment.lines_changed,
      document_set_changed: impactAssessment.document_set_changed,
      review_event_opened: sourceReviewEventOpened,
      lift_actions: false,
      wrike_writes: false,
      Assessment: 1,
      MaterialReviewOpened:
        sourceReviewEventOpened && impactAssessment.classification === "material" ? 1 : 0,
      ReviewEventReused: sourceReviewEventOpened ? 0 : 1,
      ImpactUnavailable: impactAssessment.classification === "impact_unavailable" ? 1 : 0
    }));
    const target = (await getTarget(outputRoute.target_id, false)) as TargetConfig | null;
    return {
      preview_status: "Replayed" as const,
      job: protectedJob,
      source_evidence: protectedJob.source_evidence,
      workspace: {
        ...workspace,
        primary_target: target ? maskTargetConfig(target) : null
      }
    };
  }

  const bytes = loaded.bytes;
  const parsed = await parseWorkbookArrayBuffer(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    workbookParseOptions(method)
  );
  const orderRows = parsed.parsed_order_rows.filter((row) => row.row_type === "order");
  if (!orderRows.length) {
    throw new WrikeIntakeRequestError(
      400,
      "The stored workbook has no order rows under this Import Method's saved parser settings."
    );
  }
  const result = await createPreviewJobForRequest(
    customer.lift_customer_id,
    {
      source_grid: {
        columns: parsed.columns,
        rows: orderRows.map((row) => row.values)
      },
      source_sheets: parsed.source_sheets,
      parsed_order_rows: parsed.parsed_order_rows,
      reference_rows: parsed.reference_rows,
      incomplete_rows: parsed.incomplete_rows,
      source_file_name: loaded.record.file_name,
      sheet_name: parsed.sheetName,
      import_method_id: method.import_method_id
    },
    undefined,
    {
      sourceEvidence,
      wrikeOrderContext: args.orderContext,
      sourceDocumentPublications: args.sourceDocumentPublications,
      referenceProofEvidenceIds: args.referenceProofEvidenceIds,
      existingJob: sourceOrder.anchor ?? undefined
    }
  );
  return {
    ...result,
    preview_status: sourceOrder.anchor ? "Replayed" as const : "Created" as const,
    source_evidence: sourceEvidence
  };
}

function wrikeEvidencePreviewErrorStatus(error: unknown) {
  return error instanceof WrikeOrderRehearsalError
    ? error.statusCode
    : error instanceof WrikeIntakeRequestError
    ? error.statusCode
    : error instanceof WrikeSourceEvidenceError && error.code === "not_found"
      ? 404
      : error instanceof WrikeSourceEvidenceError && error.code === "identity_conflict"
        ? 409
        : error instanceof WrikeSourceEvidenceError && error.code === "invalid_evidence"
          ? 400
          : error instanceof WrikeSourceEvidenceError
            ? 502
            : 500;
}

app.post("/api/customers/:liftCustomerId/import-methods/:methodId/wrike/discovery-preview", async (req, res) => {
  if (!wrikeDiscoveryPreviewEnabled) {
    res.status(423).json({
      error: "Wrike discovery preview is disabled at the API boundary."
    });
    return;
  }

  let customerId = "";
  let connectionId = "";
  let existing: WrikeConnectorSecrets = {};
  try {
    const rehearsal = authorizeWrikeOrderRehearsal({
      config: wrikeOrderRehearsalConfig,
      customer_id: req.params.liftCustomerId,
      import_method_id: req.params.methodId,
      task_id: req.body?.task_id,
      confirmation_phrase: req.body?.confirmation_phrase
    });
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    customerId = customer.lift_customer_id;
    const workspace = await getOrCreateWorkspace(customer);
    const method = workspace.import_methods.find(
      (candidate) => candidate.import_method_id === req.params.methodId
    );
    if (!method) {
      res.status(404).json({ error: "The selected Import Method does not exist." });
      return;
    }
    if (method.source !== "Wrike") {
      res.status(400).json({ error: "The selected Import Method is not a Wrike source." });
      return;
    }

    const config = normalizeWrikeSourceConfig(method.source_config.wrike);
    const readiness = getWrikeContractReadiness(config);
    if (readiness.status !== "Configured" || !config.approved_discovery_task_id || !config.connection_id) {
      res.status(400).json({
        error: "Select a customer Wrike connection and save the folder, intake-ready status, workbook rule, and approved discovery task ID first."
      });
      return;
    }
    if (config.approved_discovery_task_id !== rehearsal.task_id) {
      throw new WrikeIntakeRequestError(
        403,
        "The saved Import Method task is outside the approved Wrike rehearsal scope."
      );
    }
    connectionId = config.connection_id;
    const connection = await findCustomerSourceConnection(customer, connectionId);
    if (!connection || connection.provider !== "wrike") {
      res.status(400).json({ error: "The Import Method's customer Wrike connection is not available." });
      return;
    }
    existing = (await readCustomerSourceConnectionSecrets(customerId, connectionId)).wrike ?? {};
    const oauth = existing.oauth as WrikeOAuthCredentials | undefined;
    if (!oauth) {
      throw new WrikeConnectionError("invalid_configuration", "Wrike OAuth credentials are not configured.");
    }

    const result = await discoverApprovedWrikeTask(oauth, config);
    await writeCustomerSourceConnectionSecrets(customerId, connectionId, {
      provider: "wrike",
      wrike: { ...existing, oauth: result.credentials }
    });
    res.json(result.preview);
  } catch (error) {
    if (customerId && connectionId && error instanceof WrikeConnectionError && error.rotated_credentials) {
      await writeCustomerSourceConnectionSecrets(customerId, connectionId, {
        provider: "wrike",
        wrike: { ...existing, oauth: error.rotated_credentials }
      });
    }
    const message = error instanceof WrikeOrderRehearsalError || error instanceof WrikeIntakeRequestError
      ? error.message
      : error instanceof WrikeConnectionError
      ? error.message
      : "The bounded Wrike discovery preview failed.";
    if (error instanceof WrikeOrderRehearsalError && error.bindingDiagnostic) {
      console.warn(JSON.stringify({
        event: "wrike_rehearsal_binding_rejected",
        status_code: error.statusCode,
        diagnostic: error.bindingDiagnostic
      }));
    }
    const status = error instanceof WrikeOrderRehearsalError || error instanceof WrikeIntakeRequestError
      ? error.statusCode
      : error instanceof WrikeConnectionError && error.code === "invalid_configuration" ? 400 : 502;
    res.status(status).json({ error: message });
  }
});

app.post("/api/customers/:liftCustomerId/import-methods/:methodId/wrike/workbook-evidence", async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!wrikeWorkbookEvidenceEnabled) {
    res.status(423).json({
      error: "Wrike workbook evidence capture is disabled at the API boundary."
    });
    return;
  }

  try {
    const rehearsal = authorizeWrikeOrderRehearsal({
      config: wrikeOrderRehearsalConfig,
      customer_id: req.params.liftCustomerId,
      import_method_id: req.params.methodId,
      task_id: req.body?.task_id,
      confirmation_phrase: req.body?.confirmation_phrase
    });
    const result = await captureWrikeWorkbookEvidenceForMethod(
      req.params.liftCustomerId,
      req.params.methodId,
      { expectedTaskId: rehearsal.task_id }
    );
    const { order_context: _privateOrderContext, ...publicResult } = result;
    res.status(result.status === "Stored" ? 201 : 200).json(publicResult);
  } catch (error) {
    res.status(wrikeEvidenceCaptureErrorStatus(error)).json({
      error: wrikeEvidenceCaptureErrorMessage(error)
    });
  }
});

app.post(
  "/api/customers/:liftCustomerId/import-methods/:methodId/wrike/workbook-evidence/:evidenceId/preview",
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!wrikeEvidencePreviewEnabled) {
      res.status(423).json({
        error: "Wrike evidence preview creation is disabled at the API boundary."
      });
      return;
    }

    try {
      const rehearsal = authorizeWrikeOrderRehearsal({
        config: wrikeOrderRehearsalConfig,
        customer_id: req.params.liftCustomerId,
        import_method_id: req.params.methodId,
        task_id: req.body?.task_id,
        confirmation_phrase: req.body?.confirmation_phrase
      });
      const extension = valueAsString(req.body?.extension).trim().toLowerCase();
      if (!["xlsx", "xls", "csv"].includes(extension)) {
        res.status(400).json({ error: "The stored workbook extension is invalid." });
        return;
      }
      const result = await createWrikeEvidencePreviewForMethod({
        liftCustomerId: req.params.liftCustomerId,
        methodId: req.params.methodId,
        evidenceId: req.params.evidenceId,
        extension: extension as WrikeWorkbookExtension,
        expectedTaskId: rehearsal.task_id
      });
      res.status(result.preview_status === "Created" ? 201 : 200).json(result);
    } catch (error) {
      res.status(wrikeEvidencePreviewErrorStatus(error)).json({
        error: error instanceof Error ? error.message : "Wrike evidence preview creation failed."
      });
    }
  }
);

const sharedWrikeCapture = createSharedWrikeCapture({ ledger: intakeLedger, record: recordWrikeIntentObservation,
  reserve: reserveWrikeCursorAttempt, snapshot: customerId => readIntakeRecoverySnapshot(customerId, Number(process.env.PATHFINDER_INTAKE_SWEEP_SNAPSHOT_LIMIT)) });

async function captureManualWrikeAssurance(customerId: string, methodId: string, taskId: string) {
  if (process.env.PATHFINDER_ENABLE_INTAKE_ASSURANCE_CAPTURE !== "true" ||
    process.env.PATHFINDER_INTAKE_ASSURANCE_CUSTOMER_ID !== customerId || process.env.PATHFINDER_INTAKE_ASSURANCE_IMPORT_METHOD_ID !== methodId) return null;
  const captureConfig = getWrikeAssuranceCaptureConfig(process.env, { customer_id: customerId, import_method_id: methodId });
  const customer = await findLiftCustomer(customerId);
  const workspace = await getOrCreateWorkspace(customer);
  const method = workspace.import_methods.find(row => row.import_method_id === methodId);
  if (!method || method.source !== "Wrike" || method.status !== "Active") throw new WrikeIntakeRequestError(409, "An active Wrike Import Method is required.");
  const config = normalizeWrikeSourceConfig(method.source_config.wrike);
  const connection = await withWrikeAssuranceConnection(captureConfig, config.connection_id, () => findCustomerSourceConnection(customer, config.connection_id));
  if (!connection || connection.connection_id !== captureConfig.connection_id || connection.provider !== "wrike" || connection.status !== "Active") throw new WrikeIntakeRequestError(409, "The approved active Wrike connection is required.");
  const secrets = (await readCustomerSourceConnectionSecrets(customerId, connection.connection_id)).wrike ?? {};
  if (!secrets.oauth) throw new WrikeIntakeRequestError(409, "Wrike credentials are unavailable.");
  const discovery = await discoverWrikeCaptureScope({ credentials: secrets.oauth as WrikeOAuthCredentials, source: config,
    limits: captureConfig.discovery_limits, mode: "manual",
    saveCredentials: oauth => writeCustomerSourceConnectionSecrets(customerId, connection.connection_id, { provider: "wrike", wrike: { ...secrets, oauth } }) });
  const cycle = createWrikeAssuranceCycle({ config: captureConfig, ledger: intakeLedger, sharedCapture: sharedWrikeCapture });
  await cycle.capture({ customer_id: customerId, import_method_id: methodId, connection_id: connection.connection_id,
    configured_status_id: config.trigger_status_id, configured_status_label: config.trigger_status_label },
    { ...discovery, order_candidates: discovery.order_candidates.filter(row => row.task_id === taskId),
      pending_order_candidates: discovery.pending_order_candidates.filter(row => row.task_id === taskId) });
  try { cycle.assertPreparationAllowed(taskId); }
  catch { throw new WrikeIntakeRequestError(409, "This Wrike request requires manual review before preparation. Review Intake Exceptions."); }
  return cycle;
}

async function prepareWrikeOrderForTask(args: {
  liftCustomerId: string;
  methodId: string;
  taskId: string;
  triggerStatusId?: string;
  prequalifiedScope?: WrikePrequalifiedTaskScope;
  contractNumber?: string;
  taskUrl?: string | null;
}) {
  const assurance = await captureManualWrikeAssurance(args.liftCustomerId, args.methodId, args.taskId);
  let orderContext:
    | {
        contract_number: string;
        artwork_folder_url: string | null;
        task_title?: string;
        root_folder_id?: string;
        campaign_folder_id?: string;
        campaign_name?: string;
        order_attachment_url?: string | null;
        reference_proof_url?: string | null;
      }
    | undefined;
  let referenceProofEvidenceSet: WrikeWorkbookEvidenceRecord[] = [];
  let referenceProofArchiveFileNameTemplate = "<contract_number>_referenceProofs.zip";
  return observeWrikePreparation({ customer_id: args.liftCustomerId, import_method_id: args.methodId,
    task_id: args.taskId, contract_number: args.contractNumber, task_url: args.taskUrl, observed_at: new Date().toISOString() }, () => prepareWrikeManualIntake({
    classifyPreviewError: classifyWrikeManualIntakePreviewError,
    captureEvidence: async () => {
      const captured = await captureWrikeWorkbookEvidenceForMethod(
        args.liftCustomerId,
        args.methodId,
        {
          requireActive: true,
          expectedTaskId: args.taskId,
          taskIdOverride: args.taskId,
          triggerStatusIdOverride: args.triggerStatusId,
          prequalifiedScope: args.prequalifiedScope
        }
      );
      orderContext = captured.order_context;
      referenceProofEvidenceSet = captured.reference_proof_evidence_set;
      referenceProofArchiveFileNameTemplate = captured.reference_proof_archive_file_name_template;
      return {
        task_id: captured.task_id,
        evidence: captured.evidence
      };
    },
    createPreview: async (record) => {
      if (!orderContext) {
        throw new WrikeIntakeRequestError(409, "The qualified Wrike order context is unavailable.");
      }
      const sourceCustomer = await findLiftCustomer(args.liftCustomerId);
      const existingSourceJobs = (await listJobs()).filter(
        (job) =>
          job.customer_id === sourceCustomer.lift_customer_id &&
          job.import_method_id === args.methodId &&
          job.source_evidence?.provider === "wrike" &&
          job.source_evidence.task_id === record.task_id
      );
      const existingSourceOrder = await wrikeSourceOrderAnchorDisposition(
        sourceCustomer,
        existingSourceJobs
      );
      if (existingSourceOrder.anchor && existingSourceOrder.possibleTransport) {
        const replay = await createWrikeEvidencePreviewForMethod({
          liftCustomerId: args.liftCustomerId,
          methodId: args.methodId,
          evidenceId: record.evidence_id,
          extension: record.extension as WrikeWorkbookExtension,
          orderContext,
          referenceProofEvidenceIds: referenceProofEvidenceSet.map((evidence) => evidence.evidence_id),
          expectedTaskId: args.taskId
        });
        return {
          preview_status: replay.preview_status,
          job_id: replay.job.job_id,
          job_state: replay.job.state
        };
      }
      let previewOrderContext = orderContext;
      let sourceDocumentPublications: ProcessingJobPreview["source_document_publications"] = [];
      if (wrikeLiftDocumentPublicationConfig.enabled) {
        const loadedWorkbook = await loadWrikeWorkbookEvidence({
          customer_id: args.liftCustomerId,
          import_method_id: args.methodId,
          connection_id: record.connection_id,
          evidence_id: record.evidence_id,
          extension: record.extension as WrikeWorkbookExtension
        });
        const orderGridBinding = wrikeLiftSourceEvidenceBinding(loadedWorkbook.record);
        const orderGridPublication = await publishWrikeLiftSourceDocument({
          evidence: orderGridBinding,
          bytes: loadedWorkbook.bytes,
          config: wrikeLiftDocumentPublicationConfig
        });
        let referenceProofBinding: WrikeLiftSourceEvidenceBinding | null = null;
        let referenceProofPublication: WrikeLiftDocumentPublication | null = null;
        let referenceProofSourceEvidenceIds: string[] = [];
        if (referenceProofEvidenceSet.length === 1) {
          const evidence = referenceProofEvidenceSet[0]!;
          const loadedReferenceProof = await loadWrikeReferenceProofEvidence({
            customer_id: args.liftCustomerId,
            import_method_id: args.methodId,
            connection_id: evidence.connection_id,
            evidence_id: evidence.evidence_id
          });
          referenceProofBinding = wrikeLiftSourceEvidenceBinding(loadedReferenceProof.record);
          referenceProofSourceEvidenceIds = [loadedReferenceProof.record.evidence_id];
          referenceProofPublication = await publishWrikeLiftSourceDocument({
            evidence: referenceProofBinding,
            bytes: loadedReferenceProof.bytes,
            config: wrikeLiftDocumentPublicationConfig
          });
        } else if (referenceProofEvidenceSet.length > 1) {
          const loadedReferenceProofs = await Promise.all(
            referenceProofEvidenceSet.map((evidence) =>
              loadWrikeReferenceProofEvidence({
                customer_id: args.liftCustomerId,
                import_method_id: args.methodId,
                connection_id: evidence.connection_id,
                evidence_id: evidence.evidence_id
              })
            )
          );
          const archive = createWrikeReferenceProofZip({
            contract_number: orderContext.contract_number,
            archive_file_name_template: referenceProofArchiveFileNameTemplate,
            proofs: loadedReferenceProofs
          });
          referenceProofBinding = archive.evidence;
          referenceProofSourceEvidenceIds = archive.source_evidence_ids;
          referenceProofPublication = await publishWrikeLiftSourceDocument({
            evidence: referenceProofBinding,
            bytes: archive.bytes,
            config: wrikeLiftDocumentPublicationConfig
          });
        }
        const documentPatch = prepareWrikeLiftOrderDocumentPatch({
          task_id: record.task_id,
          order_grid: orderGridBinding,
          order_grid_publication: orderGridPublication,
          reference_proof: referenceProofBinding,
          reference_proof_publication: referenceProofPublication,
          artwork_folder_url: orderContext.artwork_folder_url
        });
        previewOrderContext = {
          ...orderContext,
          order_attachment_url: documentPatch.order_attachment,
          reference_proof_url: documentPatch.reference_proof_url
        };
        sourceDocumentPublications = [
          wrikeSourcePublicationSummary(orderGridPublication),
          ...(referenceProofPublication
            ? [wrikeSourcePublicationSummary(referenceProofPublication, referenceProofSourceEvidenceIds)]
            : [])
        ];
        if (referenceProofPublication) {
          console.info(JSON.stringify({
            event: "wrike_reference_proof_delivery_prepared",
            task_id: record.task_id,
            delivery_kind: referenceProofEvidenceSet.length > 1 ? "zip" : "pdf",
            reference_proof_count: referenceProofEvidenceSet.length,
            publication_id: referenceProofPublication.publication_id,
            source_evidence_count: referenceProofSourceEvidenceIds.length
          }));
        }
      }
      const preview = await createWrikeEvidencePreviewForMethod({
        liftCustomerId: args.liftCustomerId,
        methodId: args.methodId,
        evidenceId: record.evidence_id,
        extension: record.extension as WrikeWorkbookExtension,
        orderContext: previewOrderContext,
        sourceDocumentPublications,
        referenceProofEvidenceIds: referenceProofEvidenceSet.map((evidence) => evidence.evidence_id),
        expectedTaskId: args.taskId
      });
      return {
        preview_status: preview.preview_status,
        job_id: preview.job.job_id,
        job_state: preview.job.state
      };
    }
  })).then(async result => {
    if (assurance) {
      const snapshot = await readIntakeRecoverySnapshot(args.liftCustomerId, Number(process.env.PATHFINDER_INTAKE_SWEEP_SNAPSHOT_LIMIT));
      await assurance.observe({ jobs: snapshot.jobs, submits: snapshot.submits });
    }
    return result;
  }, async error => {
    await assurance?.preparationFailed(args.taskId);
    throw error;
  });
}

function scheduledReconciliationVerification(
  strict: ReturnType<typeof verifyScheduledUncertainProviderOrder>
): LiftOrderAssociationVerification {
  return {
    order_number: strict.order_number,
    customer_id: strict.customer_id,
    customer_name: strict.customer_name,
    order_title: strict.order_title,
    contract_number: strict.contract_number,
    created_by: strict.created_by,
    order_status: strict.order_status,
    line_count: strict.line_count,
    fetched_at: strict.fetched_at,
    external_order_id: strict.external_order_id,
    company_id: strict.company_id,
    po_number: strict.po_number,
    order_type: strict.order_type,
    line_fingerprint: strict.line_fingerprint,
    submit_attempt_id: strict.submit_attempt_id,
    request_fingerprint: strict.request_fingerprint
  };
}

async function reconcileScheduledWrikeUncertainJob(
  job: ProcessingJobPreview,
  attempts: SubmitAttempt[],
  recover: ReturnType<typeof createWrikeTimeoutRecovery>
) {
  const customer = await findLiftCustomer(wrikeScheduledIntakeConfig.customer_id);
  const attempt = selectScheduledUncertainAttempt({ job, attempts });
  const workspace = await getOrCreateWorkspace(customer);
  const route = workspace.output_routes.find(
    (candidate) => candidate.output_route_id === job.output_route_id
  );
  const target = route
    ? ((await getTarget(route.target_id, false)) as TargetConfig | null)
    : null;
  if (!route || !target) {
    throw new ScheduledUncertainReconciliationError(
      "route_missing",
      "The scheduled job output route or target is unavailable for reconciliation."
    );
  }

  // Ext_ID is the durable identity shared by the reserved Pathfinder attempt
  // and the Lift order. Never repeat the create-order POST after an uncertain
  // response; query AS360Orders by p3 and fail closed unless one exact order
  // passes the full customer, contract, type, and line-identity contract.
  const lookup = await recover(attempt, timeoutMs => fetchLiftOrderLookup({
    target,
    route,
    orderNumber: "",
    customerId: job.submit_customer_id,
    externalId: attempt.ext_id,
    timeoutMs
  }));
  if (!lookup) return { outcome: "reconciliation_needed" as const };
  if (!lookup.ok) {
    throw new ScheduledUncertainReconciliationError(
      "provider_lookup_failed",
      "Lift order reconciliation lookup failed."
    );
  }

  let orderNumber: string;
  try {
    orderNumber = resolveScheduledUncertainProviderOrderNumber({
      provider_payload: lookup.payload,
      external_id: attempt.ext_id
    });
  } catch (error) {
    if (
      error instanceof ScheduledUncertainReconciliationError &&
      error.code === "provider_order_missing"
    ) {
      return { outcome: "reconciliation_needed" as const };
    }
    throw error;
  }

  const providerCompanyId =
    route.company_id ??
    routeEnvironmentForTarget(target, route)?.headers.Company ??
    target.lift.headers.Company;
  const strict = verifyScheduledUncertainProviderOrder({
    job,
    attempt,
    order_number: orderNumber,
    provider_payload: lookup.payload,
    provider_company_id: providerCompanyId,
    expected_order_type:
      valueAsString(job.lift_payload.order.order_type).trim() ||
      target.output_templates
        .find((candidate) => candidate.output_template_id === route.output_template_id)
        ?.name.replace(/^Lift\s+/i, "").trim() ||
      route.output_template.replace(/^Lift\s+/i, ""),
    fetched_at: lookup.fetched_at
  });
  const associated = await associateJobWithLiftOrder(customer, {
    job_id: job.job_id,
    order_number: orderNumber,
    expected_current_order_number: null,
    linked_by_email: null,
    reason: "Automatically reconciled from the reserved submit Ext_ID after an uncertain Lift response.",
    verification: scheduledReconciliationVerification(strict),
    source: "scheduled_uncertain_reconciliation",
    expected_uncertain_attempt: {
      ...(attempt.response.error_translation?.category === "timeout"
        ? { timeout_snapshot: { job_updated_at: job.updated_at, attempt } } : {}),
      attempt_id: attempt.attempt_id,
      idempotency_key: attempt.idempotency_key,
      request_fingerprint: attempt.request_fingerprint?.trim() || null
    }
  });
  if (!associated) {
    throw new ScheduledUncertainReconciliationError(
      "job_missing",
      "The scheduled job disappeared during reconciliation."
    );
  }
  if (attempt.response.error_translation?.category === "timeout") {
    console.log(JSON.stringify({
      event: "wrike_lift_timeout_association",
      result: associated.reused ? "reused" : "reconciled",
      after_timeout_ms: Date.now() - Date.parse(attempt.updated_at)
    }));
  }
  return { outcome: associated.reused ? "replayed" as const : "reconciled" as const };
}

async function submitScheduledWrikeJobOnce(jobId: string, recover: ReturnType<typeof createWrikeTimeoutRecovery>) {
  const customer = await findLiftCustomer(wrikeScheduledIntakeConfig.customer_id);
  let existingJob = await getJob(customer, jobId);
  if (!existingJob) throw new Error("WrikeScheduledSubmitJobMissing");
  const marker = existingJob.scheduled_wrike_intake;
  if (
    existingJob.customer_id !== wrikeScheduledIntakeConfig.customer_id ||
    existingJob.import_method_id !== wrikeScheduledIntakeConfig.import_method_id ||
    marker?.source !== "scheduled_polling" ||
    marker.import_method_id !== wrikeScheduledIntakeConfig.import_method_id ||
    marker.task_id !== existingJob.source_evidence?.task_id
  ) {
    throw new Error("WrikeScheduledSubmitBoundaryMismatch");
  }
  if (valueAsString(existingJob.target_order_number).trim()) {
    return { reused: true };
  }

  // An earlier Lift request may have timed out after Lift created the order.
  // Classify that exact durable state before certification refresh so the
  // scheduler neither retries transport nor reports a recurring submit
  // failure while an operator performs the strict association workflow.
  const existingTransportAttempts = (await listSubmitAttemptsForJob(customer, existingJob.job_id))
    .filter((attempt) => !["Blocked", "Gate Locked"].includes(attempt.state));
  if (existingTransportAttempts.some((attempt) => attempt.state === "Submission Uncertain")) {
    return reconcileScheduledWrikeUncertainJob(existingJob, existingTransportAttempts, recover);
  }

  const existingImportMethodId = existingJob.import_method_id;
  const workspace = await getOrCreateWorkspace(customer);
  const method = workspace.import_methods.find(
    (candidate) => candidate.import_method_id === existingImportMethodId
  );
  const recoveredOrderTitle = wrikeScheduledDuplicateNameRecoveryTitle({
    order_title: existingJob.lift_payload.order.order_title ?? "",
    task_title: existingJob.source_evidence?.task_title,
    configured_task_title:
      method?.source === "Wrike"
        ? normalizeWrikeSourceConfig(method.source_config.wrike).order_task_title
        : undefined,
    target_order_number: existingJob.target_order_number,
    attempts: existingTransportAttempts
  });
  if (recoveredOrderTitle) {
    existingJob = await persistJobSnapshot(customer, {
      ...existingJob,
      state: "Ready",
      canonical_order: {
        ...existingJob.canonical_order,
        order: {
          ...existingJob.canonical_order.order,
          order_title: recoveredOrderTitle
        }
      },
      order_name_resolution_result: existingJob.order_name_resolution_result
        ? { ...existingJob.order_name_resolution_result, value: recoveredOrderTitle }
        : undefined,
      lift_payload: {
        ...existingJob.lift_payload,
        order: { ...existingJob.lift_payload.order, order_title: recoveredOrderTitle }
      },
      submit_request_masked: {
        ...existingJob.submit_request_masked,
        body: {
          ...existingJob.submit_request_masked.body,
          order: {
            ...existingJob.submit_request_masked.body.order,
            order_title: recoveredOrderTitle
          }
        }
      }
    });
  }

  // A source task can acquire a newer preview job when its workbook or Import Method
  // fingerprint changes. Never treat that new preview identity as permission to submit
  // the same Wrike task again after any sibling job has reached transport.
  const siblingJobs = findWrikeSourceTaskSiblingJobs({
    current: existingJob,
    jobs: await listJobs()
  });
  for (const sibling of siblingJobs) {
    if (valueAsString(sibling.target_order_number).trim()) {
      return { reused: true };
    }
    const siblingAttempts = await listSubmitAttemptsForJob(customer, sibling.job_id);
    if (siblingAttempts.some((attempt) => !["Blocked", "Gate Locked"].includes(attempt.state))) {
      return { reused: true };
    }
  }

  const job = await refreshJobSubmitCertification(customer, existingJob);
  const outputRoute = workspace.output_routes.find(
    (route) => route.output_route_id === job.output_route_id
  );
  if (!outputRoute) throw new Error("WrikeScheduledSubmitRouteMissing");
  const target = (await getTarget(outputRoute.target_id, false)) as TargetConfig | null;
  if (!target) throw new Error("WrikeScheduledSubmitTargetMissing");
  const submitProfile = submitProfileFromJob(outputRoute, job);
  if (submitProfile.mode !== "live_customer" || job.sandbox) {
    throw new Error("WrikeScheduledSubmitRequiresLiveCustomerProfile");
  }
  if (!job.submit_certification?.can_submit || !job.submit_integrity?.fingerprint) {
    throw new Error("WrikeScheduledSubmitNotCertified");
  }

  const unmaskedSubmitRequest = buildLiftSubmitRequest(
    job.lift_payload,
    liftConfigForRoute(target, outputRoute)
  );
  const submitRequestMasked = maskLiftSubmitRequest(unmaskedSubmitRequest);
  const submitIntegrity = assertReviewedSubmitIntegrity({
    job,
    reviewed_fingerprint: job.submit_integrity.fingerprint,
    current_submit_request_masked: submitRequestMasked
  });
  const idempotencyKey = buildSubmitIdempotencyKey(job, submitIntegrity.fingerprint);
  const existingAttempt = await getSubmitAttemptByIdempotencyKey(customer, idempotencyKey);
  if (existingAttempt && !["Blocked", "Gate Locked"].includes(existingAttempt.state)) {
    if (existingAttempt.state === "Submitted" && existingAttempt.response.lift_order_id) {
      return { reused: true };
    }
    if (existingAttempt.state === "Submission Uncertain") {
      return reconcileScheduledWrikeUncertainJob(existingJob, existingTransportAttempts, recover);
    }
    throw new Error("WrikeScheduledSubmitAlreadyAttempted");
  }

  const documentPreflight = await preflightSubmitDocuments({
    job,
    publication_enabled: wrikeLiftDocumentPublicationConfig.enabled,
    delivery_bucket_name: wrikeLiftDocumentPublicationConfig.bucket_name
  });

  // Discovery and evidence capture can precede submission by several seconds.
  // Re-read the exact task at the last safe boundary so a status transition
  // after capture cannot reserve or send a Lift request.
  if (!method || method.source !== "Wrike" || method.status !== "Active") {
    throw new Error("WrikeScheduledSubmitMethodInactive");
  }
  const sourceConfig = normalizeWrikeSourceConfig(method.source_config.wrike);
  if (
    !sourceConfig.connection_id ||
    !sourceConfig.trigger_status_id ||
    !sourceConfig.trigger_status_label
  ) {
    throw new WrikeConnectionError(
      "invalid_configuration",
      "The scheduled Wrike source is missing its exact intake-ready status configuration."
    );
  }
  const sourceConnection = await findCustomerSourceConnection(
    customer,
    sourceConfig.connection_id
  );
  if (
    !sourceConnection ||
    sourceConnection.provider !== "wrike" ||
    sourceConnection.status !== "Active"
  ) {
    throw new WrikeConnectionError(
      "invalid_configuration",
      "The scheduled Wrike source connection is not active."
    );
  }
  const sourceConnectionSecrets = await readCustomerSourceConnectionSecrets(
    customer.lift_customer_id,
    sourceConnection.connection_id
  );
  const existingWrikeSecrets = sourceConnectionSecrets.wrike ?? {};
  const sourceOauth = existingWrikeSecrets.oauth as WrikeOAuthCredentials | undefined;
  if (!sourceOauth) {
    throw new WrikeConnectionError(
      "invalid_configuration",
      "Wrike OAuth credentials are not configured."
    );
  }
  try {
    const statusCheck = await verifyWrikeTaskTriggerStatus(sourceOauth, {
      task_id: marker.task_id,
      trigger_status_id: sourceConfig.trigger_status_id,
      trigger_status_label: sourceConfig.trigger_status_label
    });
    await writeCustomerSourceConnectionSecrets(
      customer.lift_customer_id,
      sourceConnection.connection_id,
      {
        provider: "wrike",
        wrike: { ...existingWrikeSecrets, oauth: statusCheck.credentials }
      }
    );
  } catch (error) {
    if (error instanceof WrikeConnectionError && error.rotated_credentials) {
      await writeCustomerSourceConnectionSecrets(
        customer.lift_customer_id,
        sourceConnection.connection_id,
        {
          provider: "wrike",
          wrike: { ...existingWrikeSecrets, oauth: error.rotated_credentials }
        }
      );
    }
    throw error;
  }

  const reservedAttempt = createSubmitAttempt({
    job,
    idempotencyKey,
    attemptId: submitAttemptId(job.customer_id, idempotencyKey),
    requestFingerprint: submitIntegrity.fingerprint,
    documentPreflight,
    state: "Submission Uncertain",
    blockingItems: [],
    certification: job.submit_certification,
    submitRequestMasked,
    message: "Scheduled submit intent reserved before the external Lift request."
  });
  const reservation = await reserveSubmitAttempt(customer, reservedAttempt);
  if (!reservation.created) {
    if (
      reservation.attempt.state === "Submitted" &&
      reservation.attempt.response.lift_order_id
    ) {
      return { reused: true };
    }
    if (reservation.attempt.state === "Submission Uncertain") {
      return reconcileScheduledWrikeUncertainJob(job, [reservation.attempt], recover);
    }
    throw new Error("WrikeScheduledSubmitReservationExists");
  }

  const transportResult = await submitLiftOrder(unmaskedSubmitRequest, {
    mode: liftSubmitTransportMode,
    mockScenario: liftMockScenario
  });
  const attemptState = classifySubmitAttemptState(transportResult);
  const finalized = await finalizeReservedSubmitAttempt(customer, {
    ...reservation.attempt,
    state: attemptState,
    response: transportResult,
    updated_at: new Date().toISOString()
  });
  if (attemptState === "Submission Uncertain") {
    const saved = await getJob(customer, jobId);
    if (!saved) throw new Error("WrikeScheduledSubmitJobMissing");
    return reconcileScheduledWrikeUncertainJob(saved, [finalized], recover);
  }
  if (attemptState !== "Submitted" || !transportResult.lift_order_id) {
    throw new Error("WrikeScheduledSubmitNeedsReconciliation");
  }
  return { reused: false };
}

async function runConfiguredWrikeIntakeCore(args: {
  config: ReturnType<typeof getWrikeScheduledIntakeConfig>;
  markScheduled: boolean;
}) {
  const assuranceConfig = args.config.enabled && (args.markScheduled ||
    (process.env.PATHFINDER_INTAKE_ASSURANCE_CUSTOMER_ID === args.config.customer_id &&
      process.env.PATHFINDER_INTAKE_ASSURANCE_IMPORT_METHOD_ID === args.config.import_method_id))
    ? getWrikeAssuranceCaptureConfig(process.env, args.config) : null;
  const assurance = assuranceConfig?.enabled
    ? createWrikeAssuranceCycle({ config: assuranceConfig, ledger: intakeLedger, sharedCapture: sharedWrikeCapture }) : null;
  if (
    args.config.enabled &&
    (!wrikeWorkbookEvidenceEnabled ||
      !wrikeEvidencePreviewEnabled ||
      !wrikeLiftDocumentPublicationConfig.enabled)
  ) {
    throw new Error(
      "Wrike intake requires evidence capture, preview creation, and Lift document publication."
    );
  }

  let customer: LiftCustomer | null = null;
  let connection: CustomerSourceConnection | null = null;
  let existingSecrets: WrikeConnectorSecrets | null = null;
  let discovery: WrikeScopedIntakeDiscoveryResult | null = null;
  let shadowScope: WrikeShadowInput["scope"] | null = null;
  const intakeResult = await runWrikeScheduledIntake({
    config: args.config,
    discover: async () => {
      customer = await findLiftCustomer(args.config.customer_id);
      const workspace = await getOrCreateWorkspace(customer);
      const method = workspace.import_methods.find(
        (candidate) => candidate.import_method_id === args.config.import_method_id
      );
      if (!method || method.source !== "Wrike" || method.status !== "Active") {
        throw new WrikeIntakeRequestError(
          400,
          "Choose the exact active Wrike Import Method before running discovery."
        );
      }
      const config = normalizeWrikeSourceConfig(method.source_config.wrike);
      // The production scheduler gate is the activation boundary. Wrike source
      // contracts intentionally normalize their legacy `enabled` field to false,
      // so requiring it here would make a separately gated scheduled intake
      // impossible to activate. The exact active Import Method and saved active
      // connection remain mandatory below.
      if (!config.connection_id) {
        throw new WrikeIntakeRequestError(
          400,
          "Save an active Wrike connection on this Import Method before running discovery."
        );
      }
      connection = await withWrikeAssuranceConnection(assuranceConfig, config.connection_id, () => findCustomerSourceConnection(customer!, config.connection_id));
      if (!connection || (assuranceConfig?.enabled && connection.connection_id !== assuranceConfig.connection_id) || connection.provider !== "wrike" || connection.status !== "Active") {
        throw new WrikeIntakeRequestError(
          400,
          "Reconnect the customer Wrike connection before running discovery."
        );
      }
      const connectionSecrets = await readCustomerSourceConnectionSecrets(
        customer.lift_customer_id,
        connection.connection_id
      );
      existingSecrets = connectionSecrets.wrike ?? {};
      const oauth = existingSecrets.oauth as WrikeOAuthCredentials | undefined;
      if (!oauth) {
        throw new WrikeConnectionError(
          "invalid_configuration",
          "Wrike OAuth credentials are not configured."
        );
      }
      const scopedDiscovery = assuranceConfig?.enabled
        ? await discoverWrikeCaptureScope({ credentials: oauth, source: config, limits: assuranceConfig.discovery_limits,
            mode: args.markScheduled ? "scheduled" : "manual_batch",
            saveCredentials: oauth => writeCustomerSourceConnectionSecrets(customer!.lift_customer_id, connection!.connection_id,
              { provider: "wrike", wrike: { ...existingSecrets, oauth } }) })
        : await discoverScopedWrikeIntakeTasks(oauth, config, { max_pages: 10, max_tasks: 10_000 });
      discovery = scopedDiscovery;
      shadowScope = { customer_id: args.config.customer_id, import_method_id: args.config.import_method_id,
        connection_id: connection.connection_id, configured_status_id: config.trigger_status_id,
        configured_status_label: config.trigger_status_label };
      if (!assuranceConfig?.enabled) await writeCustomerSourceConnectionSecrets(
        customer.lift_customer_id, connection.connection_id,
        { provider: "wrike", wrike: { ...existingSecrets, oauth: scopedDiscovery.credentials } });
      existingSecrets = { ...existingSecrets, oauth: scopedDiscovery.credentials };
      await assurance?.capture({
        customer_id: args.config.customer_id,
        import_method_id: args.config.import_method_id,
        connection_id: connection.connection_id,
        configured_status_id: config.trigger_status_id,
        configured_status_label: config.trigger_status_label
      }, scopedDiscovery);
      const resolvedRootFolderByConfiguredId = new Map(
        scopedDiscovery.root_scopes.map((scope) => [
          scope.configured_folder_id,
          scope.resolved_folder_id
        ])
      );
      return filterPreviouslyConfirmedWrikeScheduledCandidates({
        candidates: scopedDiscovery.order_candidates.map((candidate) => ({
          task_id: candidate.task_id,
          contract_number: candidate.contract_number,
          task_url: candidate.task_url,
          trigger_status_id: candidate.custom_status_id,
          prequalified_scope: {
            task_id: candidate.task_id,
            checked_at: scopedDiscovery.checked_at,
            resolved_root_folder_ids: candidate.root_folder_ids
              .map((folderId) => resolvedRootFolderByConfiguredId.get(folderId) ?? "")
              .filter(Boolean),
            parent_ids: candidate.parent_ids
          }
        })),
        jobs: await listJobs(),
        customer_id: args.config.customer_id,
        import_method_id: args.config.import_method_id
      });
    },
    prepare: wrapWrikeAssurancePreparation(assurance, async (candidate: WrikeScheduledOrderCandidate) => {
      const result = await prepareWrikeOrderForTask({
        liftCustomerId: args.config.customer_id,
        methodId: args.config.import_method_id,
        taskId: candidate.task_id,
        contractNumber: candidate.contract_number,
        taskUrl: candidate.task_url,
        triggerStatusId: candidate.trigger_status_id,
        prequalifiedScope: candidate.prequalified_scope
      });
      if (result.summary.blocked_count > 0) {
        throw buildWrikeScheduledCandidatePreparationError(result.workbooks);
      }
      for (const workbook of result.workbooks) {
        if (!args.markScheduled) continue;
        if (!workbook.job_id) continue;
        const createdJob = await getJob(
          customer ?? (await findLiftCustomer(args.config.customer_id)),
          workbook.job_id
        );
        if (!createdJob) throw new Error("WrikeScheduledPreviewMissing");
        await persistJobSnapshot(
          customer ?? (await findLiftCustomer(args.config.customer_id)),
          {
            ...createdJob,
            scheduled_wrike_intake: {
              source: "scheduled_polling",
              task_id: candidate.task_id,
              import_method_id: args.config.import_method_id,
              discovered_at: result.prepared_at
            }
          }
        );
      }
      return {
        task_id: candidate.task_id,
        status: result.summary.created_count > 0 ? "Created" : "Replayed",
        job_ids: result.workbooks
          .map((workbook) => workbook.job_id)
          .filter((jobId): jobId is string => Boolean(jobId))
      };
    })
  }).catch(async (error) => {
    if (
      customer &&
      connection &&
      existingSecrets &&
      error instanceof WrikeConnectionError &&
      error.rotated_credentials
    ) {
      await writeCustomerSourceConnectionSecrets(
        customer.lift_customer_id,
        connection.connection_id,
        {
          provider: "wrike",
          wrike: { ...existingSecrets, oauth: error.rotated_credentials }
        }
      ).catch(() => undefined);
    }
    throw error;
  });

  return {
    customer,
    discovery: discovery as WrikeScopedIntakeDiscoveryResult | null,
    shadowScope: shadowScope as WrikeShadowInput["scope"] | null,
    intakeResult,
    assurance
  };
}

export async function runConfiguredWrikeScheduledIntake(options: { remainingTimeMs?: () => number } = {}) {
  const core = await runConfiguredWrikeIntakeCore({
    config: wrikeScheduledIntakeConfig,
    markScheduled: true
  });
  const { customer, intakeResult } = core;
  const scheduledJobs = await listJobs();
  const scheduledSubmissionHealth = buildScheduledSubmissionHealth(
    wrikeScheduledIntakeConfig,
    scheduledJobs
  );

  // Revisit durable uncertain submissions even if their Wrike task no longer
  // appears in the current discovery result. This is the recovery queue: the
  // create-order POST is never repeated, and each candidate is resolved only
  // through the strict Ext_ID lookup above.
  const uncertainReconciliationJobIds: string[] = [];
  if (wrikeScheduledIntakeConfig.lift_submit_enabled && customer) {
    const candidates = scheduledJobs
      .filter((job) => {
        const marker = job.scheduled_wrike_intake;
        return (
          job.customer_id === wrikeScheduledIntakeConfig.customer_id &&
          job.import_method_id === wrikeScheduledIntakeConfig.import_method_id &&
          marker?.source === "scheduled_polling" &&
          marker.import_method_id === wrikeScheduledIntakeConfig.import_method_id &&
          marker.task_id === job.source_evidence?.task_id &&
          job.source_evidence?.provider === "wrike" &&
          !valueAsString(job.target_order_number).trim()
        );
      })
      .sort((left, right) =>
        Date.parse(left.created_at) - Date.parse(right.created_at) ||
        left.job_id.localeCompare(right.job_id)
      );
    for (const job of candidates) {
      const attempts = await listSubmitAttemptsForJob(customer, job.job_id);
      if (attempts.some((attempt) => attempt.state === "Submission Uncertain")) {
        uncertainReconciliationJobIds.push(job.job_id);
      }
      if (uncertainReconciliationJobIds.length >= wrikeScheduledIntakeConfig.max_candidates) {
        break;
      }
    }
  }

  const recover = createWrikeTimeoutRecovery({ remainingTimeMs: options.remainingTimeMs });
  const scheduledSubmit = wrikeScheduledIntakeConfig.lift_submit_enabled
    ? await runWrikeScheduledSubmits({
        candidates: Array.from(
          new Set([
            ...uncertainReconciliationJobIds,
            ...intakeResult.results.flatMap((result) => result.job_ids)
          ])
        )
          .slice(0, wrikeScheduledIntakeConfig.max_candidates)
          .map((job_id) => ({ job_id })),
        submit: ({ job_id }) => submitScheduledWrikeJobOnce(job_id, recover)
      })
    : {
        eligible_count: 0,
        submitted_count: 0,
        replayed_count: 0,
        reconciliation_needed_count: 0,
        reconciled_count: 0,
        failed_count: 0,
        outcomes: []
      };

  const statusWriteback = wrikeScheduledIntakeConfig.status_writeback_enabled
    ? await runWrikeScheduledStatusWritebacks({
        candidates: (await listJobs())
          .filter((job) => {
            const marker = job.scheduled_wrike_intake;
            if (
              job.customer_id !== wrikeScheduledIntakeConfig.customer_id ||
              job.import_method_id !== wrikeScheduledIntakeConfig.import_method_id ||
              marker?.source !== "scheduled_polling" ||
              marker.import_method_id !== wrikeScheduledIntakeConfig.import_method_id ||
              marker.task_id !== job.source_evidence?.task_id ||
              job.source_evidence?.provider !== "wrike" ||
              !valueAsString(job.target_order_number).trim()
            ) {
              return false;
            }
            if (
              job.target_order_association_history?.at(-1)
                ?.automatic_wrike_status_writeback_suppressed
            ) {
              return false;
            }
            const orderNumber = valueAsString(job.target_order_number).trim().toUpperCase();
            return !(job.wrike_status_writebacks ?? []).some(
              (entry) =>
                entry.task_id === marker.task_id && entry.order_number === orderNumber
            );
          })
          .sort((left, right) =>
            Date.parse(left.scheduled_wrike_intake?.discovered_at ?? left.created_at) -
              Date.parse(right.scheduled_wrike_intake?.discovered_at ?? right.created_at) ||
            left.job_id.localeCompare(right.job_id)
          )
          .slice(0, wrikeScheduledIntakeConfig.max_candidates)
          .map((job) => ({ job_id: job.job_id })),
        writeBack: async ({ job_id }) => {
          const scheduledCustomer =
            customer ?? (await findLiftCustomer(wrikeScheduledIntakeConfig.customer_id));
          const result = await postWrikeStatusLinkForJob({
            customer: scheduledCustomer,
            job_id,
            prepared_by_email: null
          });
          return { reused: result.reused };
        }
      })
    : {
        eligible_count: 0,
        posted_count: 0,
        replayed_count: 0,
        failed_count: 0,
        outcomes: []
      };

  if (core.assurance) {
    const snapshot = await readStore();
    await core.assurance.observe({ jobs: snapshot.jobs, submits: snapshot.submit_attempts });
  }

  const result = {
    ...intakeResult,
    discovery_summary: core.discovery?.summary ?? {
      task_count: 0,
      scoped_task_count: 0,
      order_identity_match_count: 0,
      order_status_match_count: 0,
      order_status_and_identity_match_count: 0,
      order_vendor_match_count: 0,
      order_contract_ready_count: 0,
      eligible_order_count: 0,
      pending_order_count: 0,
      placard_order_pending_count: 0,
      likely_pending_order_count: 0,
      eligible_shipping_task_count: 0,
      order_status_id_count: 0,
      order_identity_status_ids: [],
      resolved_order_status_ids: [],
      shipping_status_id_count: 0
    },
    scheduled_submit: scheduledSubmit,
    submission_inhibited_ready_count:
      scheduledSubmissionHealth.state === "submission_inhibited"
        ? scheduledSubmissionHealth.ready_count
        : 0,
    status_writeback: statusWriteback,
    capabilities: {
      ...intakeResult.capabilities,
      wrike_writes: wrikeScheduledIntakeConfig.status_writeback_enabled,
      lift_actions: wrikeScheduledIntakeConfig.lift_submit_enabled
    }
  };

  if (customer && core.discovery) {
    const snapshot = buildWrikeOperationsSnapshot({
      runId: `wrike_scheduled_${result.checked_at.replace(/[-:.TZ]/g, "")}`,
      source: "scheduled",
      customerId: wrikeScheduledIntakeConfig.customer_id,
      methodId: wrikeScheduledIntakeConfig.import_method_id,
      result,
      rootScopes: core.discovery.root_scopes,
      pendingIntake: core.discovery.pending_order_candidates
    });
    await persistWrikeOperationsSnapshot(
      customer,
      wrikeScheduledIntakeConfig.import_method_id,
      snapshot
    ).catch((error) => {
      console.warn(JSON.stringify({
        event: "wrike_operations_snapshot_failed",
        run_id: snapshot.run_id,
        source: snapshot.source,
        failure_category: error instanceof Error ? error.name : "unknown"
      }));
    });
  }

  await observeWrikeShadow({ environment: process.env, remainingTimeMs: options.remainingTimeMs,
    input: core.shadowScope && core.discovery ? { scope: core.shadowScope, discovery: core.discovery, result } : null });
  return result;
}

/**
 * Records one aggregate-only durable failure marker before the scheduled Lambda
 * rethrows. The existing snapshot slot is intentionally reused: no source task,
 * job, provider payload, or error text is retained.
 */
export async function recordConfiguredWrikeScheduledIntakeFailure() {
  if (!wrikeScheduledIntakeConfig.enabled) return false;
  const checkedAt = new Date().toISOString();
  const customer = await findLiftCustomer(wrikeScheduledIntakeConfig.customer_id);
  const snapshot: WrikeOperationsSnapshot = {
    version: 1,
    run_id: `wrike_scheduled_failure_${checkedAt.replace(/[-:.TZ]/g, "")}`,
    source: "scheduled",
    customer_id: wrikeScheduledIntakeConfig.customer_id,
    import_method_id: wrikeScheduledIntakeConfig.import_method_id,
    checked_at: checkedAt,
    discovery_summary: {
      task_count: 0,
      scoped_task_count: 0,
      eligible_order_count: 0,
      pending_order_count: 0,
      placard_order_pending_count: 0,
      likely_pending_order_count: 0
    },
    root_scopes: [],
    pending_intake: [],
    prepared_count: 0,
    replayed_count: 0,
    failed_count: 1,
    candidate_failures: [],
    scheduled_submit: {
      eligible_count: 0,
      submitted_count: 0,
      replayed_count: 0,
      reconciliation_needed_count: 0,
      reconciled_count: 0,
      failed_count: 0
    },
    status_writeback: {
      eligible_count: 0,
      posted_count: 0,
      replayed_count: 0,
      failed_count: 0
    },
    safety: {
      lift_order_submitted: false,
      wrike_status_changed: false,
      uncertain_lift_retry_allowed: false
    }
  };
  await persistWrikeOperationsSnapshot(
    customer,
    wrikeScheduledIntakeConfig.import_method_id,
    snapshot
  );
  return true;
}

function buildWrikeOperationsSnapshot(args: {
  runId: string;
  source: "scheduled" | "operator";
  customerId: string;
  methodId: string;
  result: WrikeScheduledIntakeCompletionResult & {
    discovery_summary: WrikeScheduledIntakeCompletionResult["discovery_summary"] &
      WrikeOperationsSnapshot["discovery_summary"];
  };
  rootScopes: WrikeOperationsSnapshot["root_scopes"];
  pendingIntake: WrikeOperationsSnapshot["pending_intake"];
}): WrikeOperationsSnapshot {
  return {
    version: 1,
    run_id: args.runId,
    source: args.source,
    customer_id: args.customerId,
    import_method_id: args.methodId,
    checked_at: args.result.checked_at,
    discovery_summary: {
      task_count: args.result.discovery_summary.task_count,
      scoped_task_count: args.result.discovery_summary.scoped_task_count,
      eligible_order_count: args.result.discovery_summary.eligible_order_count,
      pending_order_count: args.result.discovery_summary.pending_order_count,
      placard_order_pending_count: args.result.discovery_summary.placard_order_pending_count,
      likely_pending_order_count: args.result.discovery_summary.likely_pending_order_count
    },
    root_scopes: args.rootScopes,
    pending_intake: args.pendingIntake.slice(0, 100),
    prepared_count: args.result.prepared_count,
    replayed_count: args.result.replayed_count,
    failed_count: args.result.failed_count,
    candidate_failures: buildCandidateFailureDetails(args.result),
    scheduled_submit: {
      eligible_count: args.result.scheduled_submit.eligible_count,
      submitted_count: args.result.scheduled_submit.submitted_count,
      replayed_count: args.result.scheduled_submit.replayed_count,
      reconciliation_needed_count:
        args.result.scheduled_submit.reconciliation_needed_count ?? 0,
      reconciled_count: args.result.scheduled_submit.reconciled_count ?? 0,
      failed_count: args.result.scheduled_submit.failed_count
    },
    status_writeback: {
      eligible_count: args.result.status_writeback.eligible_count,
      posted_count: args.result.status_writeback.posted_count,
      replayed_count: args.result.status_writeback.replayed_count,
      failed_count: args.result.status_writeback.failed_count
    },
    safety: {
      lift_order_submitted: args.result.scheduled_submit.submitted_count > 0,
      wrike_status_changed: args.result.status_writeback.posted_count > 0,
      uncertain_lift_retry_allowed: false
    }
  };
}

app.post(
  "/api/customers/:liftCustomerId/import-methods/:methodId/wrike/discovery-runs",
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const runId = `wrike_discovery_${new Date().toISOString().replace(/[-:.TZ]/g, "")}_${randomBytes(3).toString("hex")}`;
    const actorId =
      typeof res.locals.authUser?.email === "string" && res.locals.authUser.email.trim()
        ? res.locals.authUser.email.trim().toLowerCase()
        : "authenticated-operator";
    try {
      const core = await runConfiguredWrikeIntakeCore({
        config: {
          enabled: true,
          lift_submit_enabled: false,
          status_writeback_enabled: false,
          customer_id: req.params.liftCustomerId,
          import_method_id: req.params.methodId,
          max_candidates: 25
        },
        markScheduled: false
      });
      if (!core.discovery) {
        throw new Error("Wrike discovery did not return a result.");
      }
      const auditEntry = {
        audit_id: runId,
        action: "wrike_discovery_run",
        source: "operator",
        actor_id: actorId,
        created_at: core.intakeResult.checked_at,
        message:
          core.intakeResult.failed_count > 0
            ? "Discovery finished. Some ready orders need attention before they can continue. No Lift order was submitted and no Wrike status was changed."
            : "Discovery finished safely. No Lift order was submitted and no Wrike status was changed."
      } as const;
      const operatorResult = {
        ...core.intakeResult,
        discovery_summary: core.discovery.summary,
        scheduled_submit: {
          eligible_count: 0,
          submitted_count: 0,
          replayed_count: 0,
          reconciliation_needed_count: 0,
          reconciled_count: 0,
          failed_count: 0,
          outcomes: []
        },
        status_writeback: {
          eligible_count: 0,
          posted_count: 0,
          replayed_count: 0,
          failed_count: 0,
          outcomes: []
        }
      };
      const operationsSnapshot = buildWrikeOperationsSnapshot({
        runId,
        source: "operator",
        customerId: req.params.liftCustomerId,
        methodId: req.params.methodId,
        result: operatorResult,
        rootScopes: core.discovery.root_scopes,
        pendingIntake: core.discovery.pending_order_candidates
      });
      const operationsSnapshotPersisted = await persistWrikeOperationsSnapshot(
        core.customer ?? await findLiftCustomer(req.params.liftCustomerId),
        req.params.methodId,
        operationsSnapshot
      ).then(() => true).catch((error) => {
        console.warn(JSON.stringify({
          event: "wrike_operations_snapshot_failed",
          run_id: runId,
          source: "operator",
          failure_category: error instanceof Error ? error.name : "unknown"
        }));
        return false;
      });
      console.info(
        JSON.stringify({
          event: "wrike_discovery_run_completed",
          run_id: runId,
          actor_id: actorId,
          customer_id: req.params.liftCustomerId,
          import_method_id: req.params.methodId,
          checked_at: core.intakeResult.checked_at,
          eligible_count: core.discovery.summary.eligible_order_count,
          pending_count: core.discovery.summary.pending_order_count,
          prepared_count: core.intakeResult.prepared_count,
          replayed_count: core.intakeResult.replayed_count,
          failed_count: core.intakeResult.failed_count,
          lift_actions: false,
          wrike_writes: false
        })
      );
      res.json({
        run_id: runId,
        ...core.intakeResult,
        discovery_summary: core.discovery.summary,
        root_scopes: core.discovery.root_scopes,
        pending_intake: core.discovery.pending_order_candidates,
        operations_snapshot: operationsSnapshot,
        operations_snapshot_persisted: operationsSnapshotPersisted,
        audit_entries: [auditEntry],
        safety: {
          lift_order_submitted: false,
          wrike_status_changed: false,
          uncertain_lift_retry_allowed: false
        },
        capabilities: {
          ...core.intakeResult.capabilities,
          lift_actions: false,
          wrike_writes: false
        }
      });
    } catch (error) {
      console.warn(
        JSON.stringify({
          event: "wrike_discovery_run_failed",
          run_id: runId,
          actor_id: actorId,
          customer_id: req.params.liftCustomerId,
          import_method_id: req.params.methodId,
          failure_category: error instanceof Error ? error.name : "unknown",
          lift_actions: false,
          wrike_writes: false
        })
      );
      const status =
        error instanceof WrikeIntakeRequestError
          ? error.statusCode
          : error instanceof WrikeConnectionError && error.code === "invalid_configuration"
            ? 400
            : error instanceof WrikeConnectionError
              ? 502
              : 500;
      res.status(status).json({
        error:
          error instanceof WrikeIntakeRequestError || error instanceof WrikeConnectionError
            ? error.message
            : "Discovery could not finish. No Lift order was submitted and no Wrike status was changed.",
        run_id: runId,
        safety: {
          lift_order_submitted: false,
          wrike_status_changed: false,
          uncertain_lift_retry_allowed: false
        }
      });
    }
  }
);

app.post(
  "/api/customers/:liftCustomerId/import-methods/:methodId/wrike/prepare-order",
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!wrikeManualIntakeEnabled) {
      res.status(423).json({
        error: "Wrike manual intake is disabled at the API boundary."
      });
      return;
    }
    if (!wrikeWorkbookEvidenceEnabled || !wrikeEvidencePreviewEnabled) {
      res.status(423).json({
        error:
          "Wrike manual intake requires both immutable workbook evidence and preview creation to remain enabled."
      });
      return;
    }

    try {
      const rehearsal = authorizeWrikeOrderRehearsal({
        config: wrikeOrderRehearsalConfig,
        customer_id: req.params.liftCustomerId,
        import_method_id: req.params.methodId,
        task_id: req.body?.task_id,
        confirmation_phrase: req.body?.confirmation_phrase
      });
      const result = await prepareWrikeOrderForTask({
        liftCustomerId: req.params.liftCustomerId,
        methodId: req.params.methodId,
        taskId: rehearsal.task_id
      });
      res.json(result);
    } catch (error) {
      res.status(wrikeEvidenceCaptureErrorStatus(error)).json({
        error: wrikeEvidenceCaptureErrorMessage(error)
      });
    }
  }
);

app.get("/api/submit-runtime", (_req, res) => {
  res.json({
    external_submit_enabled: externalLiftSubmitEnabled,
    transport_mode: liftSubmitTransportMode,
    live_transport_enabled: liftSubmitTransportMode !== "dry_run",
    live_customer_submit_allowed: liveCustomerSubmitAllowed
  });
});

app.get("/api/email/status", (_req, res) => {
  try {
    const config = getEmailRuntimeConfig();
    const fromDomain = config.from.includes("@") ? config.from.split("@").pop()?.replace(">", "") ?? null : null;
    const statusReplyToDomain = config.statusReplyTo.includes("@") ? config.statusReplyTo.split("@").pop() ?? null : null;
    const globalAllowedDomainCount = globallyAllowedStatusAccessDomains().size;
    const items = [
      {
        item_id: "mode",
        status: config.mode === "ses" ? "Ready" : "Warning",
        label: "Delivery mode",
        message:
          config.mode === "ses"
            ? "Status-link email is configured to send through Amazon SES."
            : "Status-link email is in log mode; links are logged instead of delivered."
      },
      {
        item_id: "sender",
        status: fromDomain === "notify.vornan.co" ? "Ready" : "Warning",
        label: "Sender domain",
        message: fromDomain ? `Sender domain is ${fromDomain}.` : "Sender domain could not be detected."
      },
      {
        item_id: "reply-to",
        status: statusReplyToDomain === "vornan.co" ? "Ready" : "Warning",
        label: "Status reply-to",
        message: `Status replies route to ${config.statusReplyTo}.`
      },
      {
        item_id: "ses-region",
        status: config.sesRegion ? "Ready" : "Blocked",
        label: "SES region",
        message: config.sesRegion ? `Amazon SES region is ${config.sesRegion}.` : "SES region is missing."
      },
      {
        item_id: "configuration-set",
        status: config.sesConfigurationSet ? "Ready" : "Warning",
        label: "SES events",
        message: config.sesConfigurationSet
          ? `SES configuration set ${config.sesConfigurationSet} is configured.`
          : "SES configuration set is not configured; provider event publishing may be limited."
      },
      {
        item_id: "global-status-domains",
        status: globalAllowedDomainCount > 0 ? "Ready" : "Warning",
        label: "Global status domains",
        message:
          globalAllowedDomainCount > 0
            ? `${globalAllowedDomainCount} trusted domain${globalAllowedDomainCount === 1 ? "" : "s"} can request status links across customers.`
            : "No global trusted domains are configured for cross-customer status lookup."
      },
      {
        item_id: "public-intake-email-verification",
        status: publicIntakeEmailVerificationAvailable() ? "Ready" : "Warning",
        label: "Order dropbox email verification",
        message: publicIntakeEmailVerificationAvailable()
          ? "One-time work-email verification is available for published customer order pages."
          : "One-time work-email verification remains unavailable until its server gate and SES delivery are both enabled."
      }
    ];

    res.json({
      mode: config.mode,
      sender: {
        from: config.from,
        from_domain: fromDomain,
        status_reply_to: config.statusReplyTo,
        status_reply_to_domain: statusReplyToDomain
      },
      ses: {
        region: config.sesRegion,
        configuration_set: config.sesConfigurationSet ?? null
      },
      public_status_access: {
        global_allowed_domains_configured: globalAllowedDomainCount
      },
      public_intake_email_verification: {
        gate_enabled: publicIntakeEmailVerificationEnabled,
        available: publicIntakeEmailVerificationAvailable(),
        delivery_mode: config.mode,
        debug_code_enabled: publicIntakeEmailVerificationDebugAvailable(),
        code_ttl_minutes: Math.round(publicIntakeEmailVerificationTtlMs / 60_000),
        max_attempts: publicIntakeEmailVerificationMaxAttempts
      },
      readiness: {
        status: items.some((item) => item.status === "Blocked")
          ? "Blocked"
          : items.some((item) => item.status === "Warning")
            ? "Warning"
            : "Ready",
        items
      }
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Email runtime configuration is invalid."
    });
  }
});

app.get("/api/sample-order", (_req, res) => {
  const canonicalValidation = validateCanonicalOrder(sampleCanonicalOrder);
  const liftPayload = generateLiftPayload(sampleCanonicalOrder, {
    jobId: "job_20260618_000001",
    canonicalOrderId: "co_20260618_000001"
  });
  const liftValidation = validateLiftPayload(liftPayload);
  const submitRequest = maskLiftSubmitRequest(buildLiftSubmitRequest(liftPayload));

  res.json({
    canonicalOrder: sampleCanonicalOrder,
    canonicalValidation,
    liftPayload,
    liftValidation,
    submitRequest
  });
});

function applyCanonicalRegistryOverrides(
  overrides: Record<string, CanonicalFieldOverride>,
  usageByPath: Record<string, CanonicalFieldUsageSummary>
): Array<CanonicalFieldDefinition & { origin: "core" | "custom"; usage: CanonicalFieldUsageSummary }> {
  return canonicalFieldRegistry.map((field) => {
    const override = overrides[field.field_id];
    if (!override) {
      return {
        ...field,
        origin: "core",
        usage: usageByPath[field.path] ?? {
          import_method_mappings: 0,
          saved_mapping_templates: 0,
          output_template_mappings: 0,
          output_template_tokens: 0,
          value_rules: 0,
          total: 0
        }
      };
    }

    return {
      ...field,
      label: override.label ?? field.label,
      aliases: override.aliases ?? field.aliases,
      status: override.status ?? field.status,
      description: override.description ?? field.description,
      origin: "core",
      usage: usageByPath[field.path] ?? {
        import_method_mappings: 0,
        saved_mapping_templates: 0,
        output_template_mappings: 0,
        output_template_tokens: 0,
        value_rules: 0,
        total: 0
      }
    };
  });
}

async function buildCanonicalRegistryResponse() {
  const registry = await getCanonicalRegistryOverrides();
  const governance = await getCanonicalRegistryGovernance();
  const usageByPath = await getCanonicalRegistryUsageByPath();
  const baseFields = applyCanonicalRegistryOverrides(registry.overrides, usageByPath);
  const fieldMap = new Map(baseFields.map((field) => [field.field_id, field]));
  registry.custom_fields.forEach((field) => {
    const override = registry.overrides[field.field_id];
    fieldMap.set(field.field_id, {
      ...field,
      origin: "custom",
      usage: usageByPath[field.path] ?? {
        import_method_mappings: 0,
        saved_mapping_templates: 0,
        output_template_mappings: 0,
        output_template_tokens: 0,
        value_rules: 0,
        total: 0
      },
      ...(override
        ? {
            label: override.label ?? field.label,
            aliases: override.aliases ?? field.aliases,
            status: override.status ?? field.status,
            description: override.description ?? field.description
          }
        : {})
    });
  });
  const mergedFields = Array.from(fieldMap.values());

  return {
    ...canonicalRegistryMetadata,
    updated_at: registry.updated_at ?? canonicalRegistryMetadata.updated_at,
    fields: mergedFields,
    sections: Array.from(new Set(mergedFields.map((field) => field.section))),
    field_count: mergedFields.length,
    history: governance.history,
    snapshots: governance.snapshots.map(({ fields: _fields, ...snapshot }) => snapshot)
  };
}

function csvCell(value: unknown) {
  const text = Array.isArray(value) ? value.join("; ") : value == null ? "" : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

function canonicalRegistryCsv(
  fields: Array<CanonicalFieldDefinition & { origin?: "core" | "custom"; usage?: CanonicalFieldUsageSummary }>
) {
  const columns = [
    "path",
    "label",
    "section",
    "data_type",
    "required",
    "repeatable",
    "status",
    "origin",
    "aliases",
    "description",
    "usage_total"
  ];
  const rows = fields.map((field) => [
    field.path,
    field.label,
    field.section,
    field.data_type,
    field.required,
    field.repeatable,
    field.status,
    field.origin ?? "",
    field.aliases,
    field.description,
    field.usage?.total ?? ""
  ]);

  return [columns, ...rows].map((row) => row.map(csvCell).join(",")).join("\n");
}

function comparableCanonicalField(field: CanonicalFieldDefinition) {
  return {
    path: field.path,
    label: field.label,
    section: field.section,
    data_type: field.data_type,
    required: field.required,
    repeatable: field.repeatable,
    status: field.status,
    aliases: field.aliases ?? [],
    description: field.description ?? null
  };
}

function canonicalRegistrySnapshotDiff(snapshotFields: CanonicalFieldDefinition[], currentFields: CanonicalFieldDefinition[]) {
  const snapshotByPath = new Map(snapshotFields.map((field) => [field.path, field]));
  const currentByPath = new Map(currentFields.map((field) => [field.path, field]));
  const added = currentFields.filter((field) => !snapshotByPath.has(field.path));
  const removed = snapshotFields.filter((field) => !currentByPath.has(field.path));
  const changed = currentFields
    .filter((field) => {
      const previous = snapshotByPath.get(field.path);
      return previous && JSON.stringify(comparableCanonicalField(previous)) !== JSON.stringify(comparableCanonicalField(field));
    })
    .map((field) => ({
      path: field.path,
      before: comparableCanonicalField(snapshotByPath.get(field.path) as CanonicalFieldDefinition),
      after: comparableCanonicalField(field)
    }));

  return { added, removed, changed };
}

app.get("/api/canonical-registry", async (_req, res) => {
  res.json(await buildCanonicalRegistryResponse());
});

app.get("/api/canonical-registry/export", async (req, res) => {
  const registry = await buildCanonicalRegistryResponse();
  const format = req.query.format === "csv" ? "csv" : "json";

  if (format === "csv") {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="pathfinder-canonical-registry.csv"');
    res.send(canonicalRegistryCsv(registry.fields));
    return;
  }

  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="pathfinder-canonical-registry.json"');
  res.json(registry);
});

app.get("/api/canonical-registry/snapshots/:snapshotId", async (req, res) => {
  const governance = await getCanonicalRegistryGovernance();
  const snapshot = governance.snapshots.find((candidate) => candidate.snapshot_id === req.params.snapshotId);
  if (!snapshot) {
    res.status(404).json({ error: "Canonical registry snapshot not found." });
    return;
  }

  res.json({ snapshot });
});

app.get("/api/canonical-registry/snapshots/:snapshotId/export", async (req, res) => {
  const governance = await getCanonicalRegistryGovernance();
  const snapshot = governance.snapshots.find((candidate) => candidate.snapshot_id === req.params.snapshotId);
  if (!snapshot) {
    res.status(404).json({ error: "Canonical registry snapshot not found." });
    return;
  }

  const format = req.query.format === "csv" ? "csv" : "json";
  if (format === "csv") {
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${snapshot.snapshot_id}.csv"`);
    res.send(canonicalRegistryCsv(snapshot.fields));
    return;
  }

  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${snapshot.snapshot_id}.json"`);
  res.json(snapshot);
});

app.get("/api/canonical-registry/snapshots/:snapshotId/compare", async (req, res) => {
  const governance = await getCanonicalRegistryGovernance();
  const snapshot = governance.snapshots.find((candidate) => candidate.snapshot_id === req.params.snapshotId);
  if (!snapshot) {
    res.status(404).json({ error: "Canonical registry snapshot not found." });
    return;
  }

  const current = await buildCanonicalRegistryResponse();
  const diff = canonicalRegistrySnapshotDiff(snapshot.fields, current.fields);
  res.json({
    snapshot_id: snapshot.snapshot_id,
    snapshot_version: snapshot.version,
    current_version: current.version,
    counts: {
      added: diff.added.length,
      removed: diff.removed.length,
      changed: diff.changed.length
    },
    diff
  });
});

app.put("/api/canonical-registry/fields/:fieldId", async (req, res) => {
  const registry = await getCanonicalRegistryOverrides();
  const field = [...canonicalFieldRegistry, ...registry.custom_fields].find(
    (candidate) => candidate.field_id === req.params.fieldId
  );
  if (!field) {
    res.status(404).json({ error: "Canonical field not found." });
    return;
  }

  const rawStatus = req.body?.status;
  if (rawStatus && !["Active", "Draft", "Deprecated"].includes(rawStatus)) {
    res.status(400).json({ error: "Status must be Active, Draft, or Deprecated." });
    return;
  }

  const rawAliases = req.body?.aliases;
  const aliases =
    Array.isArray(rawAliases)
      ? rawAliases.map((alias) => String(alias).trim()).filter(Boolean)
      : typeof rawAliases === "string"
        ? rawAliases.split(",").map((alias) => alias.trim()).filter(Boolean)
        : undefined;
  const label = typeof req.body?.label === "string" ? req.body.label.trim() : field.label;
  const description =
    typeof req.body?.description === "string"
      ? req.body.description.trim() || null
      : undefined;

  if (!label) {
    res.status(400).json({ error: "Label is required." });
    return;
  }

  await updateCanonicalRegistryFieldOverride(field.field_id, {
    label,
    aliases,
    status: rawStatus,
    description
  });

  res.json(await buildCanonicalRegistryResponse());
});

app.patch("/api/canonical-registry/fields/:fieldId/path", async (req, res) => {
  const registry = await getCanonicalRegistryOverrides();
  const field = registry.custom_fields.find((candidate) => candidate.field_id === req.params.fieldId);
  const newPath = typeof req.body?.path === "string" ? req.body.path.trim() : "";

  if (!field) {
    res.status(404).json({ error: "Only custom canonical fields can be renamed." });
    return;
  }
  if (!newPath) {
    res.status(400).json({ error: "New path is required." });
    return;
  }
  if (!/^[a-z][a-z0-9_]*(\[\])?(\.[a-z][a-z0-9_]*(\[\])?)*$/.test(newPath)) {
    res.status(400).json({ error: "Path must use dot notation, lowercase words, underscores, and optional [] arrays." });
    return;
  }
  if (newPath === field.path) {
    res.json(await buildCanonicalRegistryResponse());
    return;
  }

  const existingFields = [...canonicalFieldRegistry, ...registry.custom_fields];
  if (existingFields.some((candidate) => candidate.path === newPath && candidate.field_id !== field.field_id)) {
    res.status(409).json({ error: "A canonical field with this path already exists." });
    return;
  }

  const result = await renameCanonicalRegistryCustomField(field.field_id, newPath);
  if (!result) {
    res.status(404).json({ error: "Custom canonical field not found." });
    return;
  }

  res.json({
    ...(await buildCanonicalRegistryResponse()),
    migration: {
      old_path: result.old_path,
      new_path: result.new_path,
      usage: result.usage
    }
  });
});

app.post("/api/canonical-registry/fields", async (req, res) => {
  const allowedSections: CanonicalFieldSection[] = ["customer", "contacts", "source", "target", "order", "shipping", "lines"];
  const allowedDataTypes: CanonicalFieldDataType[] = ["string", "number", "integer", "boolean", "datetime", "url", "object"];
  const registry = await getCanonicalRegistryOverrides();
  const existingFields = [...canonicalFieldRegistry, ...registry.custom_fields];
  const path = typeof req.body?.path === "string" ? req.body.path.trim() : "";
  const label = typeof req.body?.label === "string" ? req.body.label.trim() : "";
  const section = req.body?.section as CanonicalFieldSection;
  const dataType = req.body?.data_type as CanonicalFieldDataType;
  const aliases =
    typeof req.body?.aliases === "string"
      ? req.body.aliases.split(",").map((alias: string) => alias.trim()).filter(Boolean)
      : Array.isArray(req.body?.aliases)
        ? req.body.aliases.map((alias: unknown) => String(alias).trim()).filter(Boolean)
        : [];
  const status = ["Active", "Draft", "Deprecated"].includes(req.body?.status) ? req.body.status : "Draft";
  const description = typeof req.body?.description === "string" ? req.body.description.trim() : undefined;

  if (!path || !label) {
    res.status(400).json({ error: "Path and label are required." });
    return;
  }
  if (!allowedSections.includes(section)) {
    res.status(400).json({ error: "Choose a valid canonical section." });
    return;
  }
  if (!allowedDataTypes.includes(dataType)) {
    res.status(400).json({ error: "Choose a valid data type." });
    return;
  }
  if (!/^[a-z][a-z0-9_]*(\[\])?(\.[a-z][a-z0-9_]*(\[\])?)*$/.test(path)) {
    res.status(400).json({ error: "Path must use dot notation, lowercase words, underscores, and optional [] arrays." });
    return;
  }
  if (existingFields.some((field) => field.path === path)) {
    res.status(409).json({ error: "A canonical field with this path already exists." });
    return;
  }

  await addCanonicalRegistryCustomField({
    path,
    label,
    section,
    data_type: dataType,
    required: Boolean(req.body?.required),
    repeatable: typeof req.body?.repeatable === "boolean" ? req.body.repeatable : path.includes("[]"),
    status,
    aliases,
    description
  });

  res.status(201).json(await buildCanonicalRegistryResponse());
});

app.delete("/api/canonical-registry/fields/:fieldId", async (req, res) => {
  const registry = await getCanonicalRegistryOverrides();
  const field = registry.custom_fields.find((candidate) => candidate.field_id === req.params.fieldId);

  if (!field) {
    res.status(404).json({ error: "Only custom canonical fields can be removed." });
    return;
  }

  const override = registry.overrides[field.field_id];
  const effectiveStatus = override?.status ?? field.status;
  if (effectiveStatus !== "Draft") {
    res.status(409).json({ error: "Only Draft custom fields can be removed. Deprecate active fields instead." });
    return;
  }

  const nextRegistry = await deleteCanonicalRegistryCustomField(field.field_id);
  if (!nextRegistry) {
    res.status(404).json({ error: "Custom canonical field not found." });
    return;
  }

  res.json(await buildCanonicalRegistryResponse());
});

app.get("/api/lift/customers", async (req, res) => {
  const shouldRefresh = req.query.refresh === "1" || req.query.refresh === "true";

  try {
    const directory = shouldRefresh ? await fetchLiftCustomerDirectory() : await readLocalCustomerSeed();
    res.json(directory);
  } catch (error) {
    const fallbackDirectory = await readLocalCustomerSeed();
    res.json({
      ...fallbackDirectory,
      warning: error instanceof Error ? error.message : "Lift customer import failed; served local seed instead."
    });
  }
});

type WorkspacePersistenceOperation = "workspace_create" | "import_method_save" | "output_route_save";

type ProofCapabilityPolicyPersistenceOperation = "customer_default_save" | "order_override_save" | "order_override_remove";
type ProofCapabilityPolicyPersistenceOutcome = "success" | "idempotent" | "conflict" | "invalid" | "temporarily_unavailable";

function emitProofCapabilityPolicyPersistenceTelemetry(args: {
  customer_id: string;
  order_number?: string | null;
  operation: ProofCapabilityPolicyPersistenceOperation;
  outcome: ProofCapabilityPolicyPersistenceOutcome;
  changed: boolean;
  duration_ms: number;
}) {
  console.info(JSON.stringify({
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [{
        Namespace: "Pathfinder/ProofCapabilityPersistence",
        Dimensions: [["Service", "Operation", "Outcome"]],
        Metrics: [
          { Name: "PersistenceRequest", Unit: "Count" },
          { Name: "PersistenceFailure", Unit: "Count" },
          { Name: "PersistenceDuration", Unit: "Milliseconds" }
        ]
      }]
    },
    event: "proof_capability_policy_persistence_complete",
    service: "pathfinder-api",
    operation: args.operation,
    outcome: args.outcome,
    customer_id_hash: createHash("sha256").update(args.customer_id).digest("hex").slice(0, 16),
    order_number_hash: args.order_number
      ? createHash("sha256").update(args.order_number).digest("hex").slice(0, 16)
      : null,
    table_classes: ["customer_workspace"],
    changed: args.changed,
    external_effects: false,
    PersistenceRequest: 1,
    PersistenceFailure: args.outcome === "success" || args.outcome === "idempotent" ? 0 : 1,
    PersistenceDuration: Math.max(0, args.duration_ms)
  }));
}

function proofCapabilityPolicyPersistenceFailure(error: unknown) {
  if (error instanceof CustomerProofCapabilityConflictError) {
    return {
      status: 409,
      outcome: "conflict" as const,
      code: "proof_capability_policy_conflict",
      message: "Vornan Proof settings changed after this customer page was loaded. Reload the customer workspace before saving again."
    };
  }
  if (error instanceof CustomerProofCapabilityValidationError) {
    return {
      status: 400,
      outcome: "invalid" as const,
      code: "proof_capability_policy_invalid",
      message: error.message
    };
  }
  return {
    status: 503,
    outcome: "temporarily_unavailable" as const,
    code: "proof_capability_policy_temporarily_unavailable",
    message: error instanceof CustomerProofCapabilityPersistenceError
      ? error.message
      : "Vornan Proof settings could not be saved right now. Reload the customer workspace before trying again."
  };
}

function emitWorkspacePersistenceTelemetry(args: {
  customer_id: string;
  operation: WorkspacePersistenceOperation;
  outcome: "success" | "conflict" | "temporarily_unavailable";
  table_classes: Array<"customer" | "workspace" | "import_method" | "output_route">;
  retained?: boolean | null;
}) {
  console.info(JSON.stringify({
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [{
        Namespace: "Pathfinder/WorkspacePersistence",
        Dimensions: [["Service", "Operation", "Outcome"]],
        Metrics: [
          { Name: "PersistenceRequest", Unit: "Count" },
          { Name: "PersistenceFailure", Unit: "Count" }
        ]
      }]
    },
    event: "workspace_persistence_complete",
    service: "pathfinder-api",
    operation: args.operation,
    outcome: args.outcome,
    customer_id_hash: createHash("sha256").update(args.customer_id).digest("hex").slice(0, 16),
    table_classes: args.table_classes,
    retained: args.retained ?? null,
    external_effects: false,
    PersistenceRequest: 1,
    PersistenceFailure: args.outcome === "success" ? 0 : 1
  }));
}

function sendWorkspacePersistenceError(
  res: Response,
  args: {
    customer_id: string;
    operation: WorkspacePersistenceOperation;
    error: unknown;
    table_classes: Array<"customer" | "workspace" | "import_method" | "output_route">;
    retained?: boolean | null;
  }
) {
  const conflict = args.error instanceof WorkspacePersistenceConflictError;
  emitWorkspacePersistenceTelemetry({
    customer_id: args.customer_id,
    operation: args.operation,
    outcome: conflict ? "conflict" : "temporarily_unavailable",
    table_classes: args.table_classes,
    retained: args.retained
  });
  res.status(conflict ? 409 : 503).json({
    code: conflict ? "workspace_save_conflict" : "workspace_temporarily_unavailable",
    retained: args.retained ?? null,
    error: conflict
      ? "This customer workspace changed while you were editing. Reload it before saving again. No preview or Lift order was submitted."
      : args.operation === "workspace_create" && args.retained === true
        ? "Customer setup was retained, but Pathfinder could not finish loading it. Try again. No preview or Lift order was submitted."
        : args.operation === "workspace_create"
          ? "Pathfinder could not finish setting up this customer workspace. Try again shortly. No preview or Lift order was submitted."
          : args.retained === true
            ? "Customer setup changes were retained, but Pathfinder could not finish reloading them. Reload this workspace. No preview or Lift order was submitted."
            : "Pathfinder could not save this customer setup right now. Reload and try again. No preview or Lift order was submitted."
  });
}

type CatalogPresetPersistenceOperation = "save" | "delete";
type CatalogPresetPersistenceOutcome = "success" | "conflict" | "invalid" | "temporarily_unavailable";

function safeRequestCorrelationId(value: unknown) {
  const candidate = typeof value === "string" ? value.trim() : "";
  return /^[a-zA-Z0-9._:-]{1,128}$/.test(candidate)
    ? candidate
    : randomBytes(12).toString("hex");
}

function emitCatalogPresetPersistenceTelemetry(args: {
  correlation_id: string;
  customer_id: string;
  output_route_id: string;
  preset_id: string;
  operation: CatalogPresetPersistenceOperation;
  outcome: CatalogPresetPersistenceOutcome;
  changed: boolean;
  duration_ms: number;
}) {
  console.info(JSON.stringify({
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [{
        Namespace: "Pathfinder/CatalogPresetPersistence",
        Dimensions: [["Service", "Operation", "Outcome"]],
        Metrics: [
          { Name: "PersistenceRequest", Unit: "Count" },
          { Name: "PersistenceFailure", Unit: "Count" },
          { Name: "PersistenceDuration", Unit: "Milliseconds" }
        ]
      }]
    },
    event: "catalog_preset_persistence_complete",
    service: "pathfinder-api",
    correlation_id: safeRequestCorrelationId(args.correlation_id),
    operation: args.operation,
    outcome: args.outcome,
    customer_id_hash: createHash("sha256").update(args.customer_id).digest("hex").slice(0, 16),
    output_route_id_hash: createHash("sha256").update(args.output_route_id).digest("hex").slice(0, 16),
    preset_id_hash: createHash("sha256").update(args.preset_id).digest("hex").slice(0, 16),
    table_classes: ["customer_workspace"],
    changed: args.changed,
    external_effects: false,
    PersistenceRequest: 1,
    PersistenceFailure: args.outcome === "success" ? 0 : 1,
    PersistenceDuration: Math.max(0, args.duration_ms)
  }));
}

function catalogPresetPersistenceFailure(error: unknown) {
  if (error instanceof WorkspacePersistenceConflictError) {
    return {
      status: 409,
      code: "catalog_preset_save_conflict",
      outcome: "conflict" as const,
      message: "Catalog presets changed after this page loaded. Reload the customer workspace before trying again. No preview or Lift order was submitted."
    };
  }
  if (error instanceof CatalogPresetValidationError) {
    return {
      status: 400,
      code: "catalog_preset_invalid",
      outcome: "invalid" as const,
      message: error.message
    };
  }
  return {
    status: 503,
    code: "catalog_preset_temporarily_unavailable",
    outcome: "temporarily_unavailable" as const,
    message: "Pathfinder could not save this catalog preset right now. Reload and try again. Existing customer settings were preserved, and no preview or Lift order was submitted."
  };
}

app.get("/api/customers/:liftCustomerId/workspace", async (req, res) => {
  try {
    const workspace = await getWorkspace(req.params.liftCustomerId);
    if (!workspace) {
      res.status(404).json({
        code: "workspace_setup_required",
        error: "This customer does not have a Pathfinder workspace yet. Confirm setup before creating one."
      });
      return;
    }
    const target = await getTarget(workspace.primary_target_id);

    const compactWorkspace = compactWorkspaceJobs({
      ...workspace,
      jobs: await sourceOrderJobProjectionWithStatus(workspace.jobs)
    });
    res.json({
      ...compactWorkspace,
      primary_target: target
    });
  } catch {
    res.status(503).json({
      code: "workspace_temporarily_unavailable",
      error: "Pathfinder could not load this customer workspace right now. Try again shortly. No preview or Lift order was submitted."
    });
  }
});

app.post("/api/customers/:liftCustomerId/workspace", async (req, res) => {
  const customerId = req.params.liftCustomerId;
  try {
    const customer = await findLiftCustomer(customerId);
    const existing = await getWorkspace(customerId);
    const workspace = existing ?? await getOrCreateWorkspace(customer);
    const target = await getTarget(workspace.primary_target_id);
    emitWorkspacePersistenceTelemetry({
      customer_id: customerId,
      operation: "workspace_create",
      outcome: "success",
      table_classes: ["customer", "workspace", "import_method", "output_route"],
      retained: true
    });
    res.status(existing ? 200 : 201).json({
      ...workspace,
      primary_target: target,
      setup_retained: true
    });
  } catch (error) {
    let retained: boolean | null = null;
    try {
      retained = Boolean(await getWorkspace(customerId));
    } catch {
      retained = null;
    }
    sendWorkspacePersistenceError(res, {
      customer_id: customerId,
      operation: "workspace_create",
      error,
      table_classes: ["customer", "workspace", "import_method", "output_route"],
      retained
    });
  }
});

app.put("/api/customers/:liftCustomerId/import-methods/:methodId", async (req, res) => {
  let retained = false;
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const workspace = await updateImportMethod(customer, req.params.methodId, req.body as Partial<ImportMethod>);
    retained = true;
    const target = await getTarget(workspace.primary_target_id);

    emitWorkspacePersistenceTelemetry({
      customer_id: req.params.liftCustomerId,
      operation: "import_method_save",
      outcome: "success",
      table_classes: ["workspace", "import_method"],
      retained: true
    });

    res.json({
      ...workspace,
      primary_target: target
    });
  } catch (error) {
    sendWorkspacePersistenceError(res, {
      customer_id: req.params.liftCustomerId,
      operation: "import_method_save",
      error,
      table_classes: ["workspace", "import_method"],
      retained
    });
  }
});

app.post("/api/customers/:liftCustomerId/import-methods/:methodId/public-intake/rotate", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const workspace = await rotateImportMethodPublicIntakeKey(customer, req.params.methodId);
    const target = await getTarget(workspace.primary_target_id);

    res.json({
      ...workspace,
      primary_target: target
    });
  } catch (error) {
    res.status(error instanceof PublicIntakeLifecycleError ? error.statusCode : 500).json({
      error: error instanceof Error ? error.message : "Customer Order Dropbox link rotation failed."
    });
  }
});

app.post("/api/customers/:liftCustomerId/import-methods/:methodId/public-intake/revoke", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const workspace = await revokeImportMethodPublicIntakeKey(customer, req.params.methodId);
    const target = await getTarget(workspace.primary_target_id);

    res.json({
      ...workspace,
      primary_target: target
    });
  } catch (error) {
    res.status(error instanceof PublicIntakeLifecycleError ? error.statusCode : 500).json({
      error: error instanceof Error ? error.message : "Customer Order Dropbox link revocation failed."
    });
  }
});

app.delete("/api/customers/:liftCustomerId/import-methods/:methodId", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const workspace = await archiveImportMethod(customer, req.params.methodId);
    const target = await getTarget(workspace.primary_target_id);

    res.json({
      ...workspace,
      primary_target: target
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Import method delete failed."
    });
  }
});

app.put("/api/customers/:liftCustomerId/output-routes/:routeId", async (req, res) => {
  let retained = false;
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const workspace = await updateOutputRoute(customer, req.params.routeId, req.body as Partial<OutputRoute>);
    retained = true;
    const target = await getTarget(workspace.primary_target_id);

    emitWorkspacePersistenceTelemetry({
      customer_id: req.params.liftCustomerId,
      operation: "output_route_save",
      outcome: "success",
      table_classes: ["workspace", "output_route", "import_method"],
      retained: true
    });

    res.json({
      ...workspace,
      primary_target: target
    });
  } catch (error) {
    sendWorkspacePersistenceError(res, {
      customer_id: req.params.liftCustomerId,
      operation: "output_route_save",
      error,
      table_classes: ["workspace", "output_route", "import_method"],
      retained
    });
  }
});

app.put("/api/customers/:liftCustomerId/status-access-policy", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const workspace = await updateStatusAccessPolicy(customer, req.body as Partial<StatusAccessPolicy>);
    const target = await getTarget(workspace.primary_target_id);

    res.json({
      ...workspace,
      primary_target: target
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Status access policy save failed."
    });
  }
});

app.post("/api/customers/:liftCustomerId/proof-capability-policy/identity", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const authUser = res.locals.authUser as { uid?: unknown } | undefined;
    const actorId = typeof authUser?.uid === "string" ? authUser.uid : "local-operator";
    const orderNumber = typeof req.body?.order_number === "string"
      ? req.body.order_number.trim().toUpperCase()
      : "";
    const expectedPolicyUpdatedAt = typeof req.body?.expected_policy_updated_at === "string"
      ? req.body.expected_policy_updated_at
      : "";
    if (!/^A\d{7,8}$/.test(orderNumber)) {
      throw new CustomerProofCapabilityValidationError(
        "A valid associated Lift order is required to verify the Proof customer identity."
      );
    }
    const previousWorkspace = await getOrCreateWorkspace(customer);
    if (previousWorkspace.proof_capability_policy.updated_at !== expectedPolicyUpdatedAt) {
      throw new CustomerProofCapabilityConflictError();
    }
    const association = await resolveCustomerProofCapabilityForOrder(orderNumber);
    if (
      association.association_status !== "associated" ||
      association.pathfinder_customer_id !== customer.lift_customer_id
    ) {
      throw new CustomerProofCapabilityValidationError(
        "The verification order is not uniquely associated with this Pathfinder customer."
      );
    }
    const { order } = await syncProofOrder(orderNumber, {
      audit_context: {
        actor_type: "operator",
        actor_id: actorId,
        correlation_id: req.get("x-request-id") ?? `proof-identity-${customer.lift_customer_id}-${orderNumber}`,
        source: "operator"
      }
    });
    if (!/^\d{1,20}$/.test(order.customer_id ?? "")) {
      throw new CustomerProofCapabilityValidationError(
        "Lift did not return a valid Proof customer identity for the associated order."
      );
    }
    const customerOrderNumbers = [...new Set((await listJobs())
      .filter((job) => job.customer_id === customer.lift_customer_id)
      .map((job) => job.target_order_number?.trim().toUpperCase())
      .filter((candidate): candidate is string => /^A\d{7,8}$/.test(candidate ?? "")))];
    const activeGrants = [...new Map((await Promise.all([
      listCustomerCapabilityProofGrants(customer.lift_customer_id),
      ...customerOrderNumbers.map((candidate) => listOrderProofGrants(candidate))
    ]))
      .flat()
      .filter((grant) => grant.status === "active" && !grant.revoked_at)
      .map((grant) => [grant.grant_id, grant])).values()];
    const auditContext = {
      actor_type: "operator" as const,
      actor_id: actorId,
      correlation_id: req.get("x-request-id") ?? `proof-identity-${customer.lift_customer_id}-${orderNumber}`,
      source: "operator" as const
    };
    await Promise.all(activeGrants.map((grant) => revokeProofGrantForCapabilityChange(
      grant.grant_id,
      new Date(),
      auditContext
    )));
    const workspace = await verifyCustomerProofCustomerIdentity(
      customer,
      order.customer_id!,
      orderNumber,
      actorId,
      expectedPolicyUpdatedAt
    );
    const postWriteActiveGrants = [...new Map((await Promise.all([
      listCustomerCapabilityProofGrants(customer.lift_customer_id),
      ...customerOrderNumbers.map((candidate) => listOrderProofGrants(candidate))
    ]))
      .flat()
      .filter((grant) => grant.status === "active" && !grant.revoked_at)
      .map((grant) => [grant.grant_id, grant])).values()];
    await Promise.all(postWriteActiveGrants.map((grant) => revokeProofGrantForCapabilityChange(
      grant.grant_id,
      new Date(),
      auditContext
    )));
    res.json({
      ...workspace,
      primary_target: await getTarget(workspace.primary_target_id),
      proof_access_revoked_count: new Set([
        ...activeGrants.map((grant) => grant.grant_id),
        ...postWriteActiveGrants.map((grant) => grant.grant_id)
      ]).size
    });
  } catch (error) {
    res.status(error instanceof CustomerProofCapabilityConflictError ? 409 : error instanceof CustomerProofCapabilityValidationError ? 400 : 500).json({
      error: error instanceof Error ? error.message : "Proof customer identity verification failed."
    });
  }
});

app.put("/api/customers/:liftCustomerId/proof-capability-policy", async (req, res) => {
  const startedAt = Date.now();
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const authUser = res.locals.authUser as { uid?: unknown } | undefined;
    const actorId = typeof authUser?.uid === "string" ? authUser.uid : "local-operator";
    const patch = req.body as Partial<CustomerProofCapabilityPolicy> & {
      expected_policy_updated_at?: unknown;
    };
    const workspace = await updateCustomerProofCapabilityPolicy(
      customer,
      {
        access_mode: patch.access_mode as CustomerProofCapabilityPolicy["access_mode"],
        review_experience: patch.review_experience as CustomerProofCapabilityPolicy["review_experience"]
      },
      actorId,
      typeof patch.expected_policy_updated_at === "string"
        ? patch.expected_policy_updated_at
        : ""
    );
    const expectedPolicyUpdatedAt = typeof patch.expected_policy_updated_at === "string"
      ? patch.expected_policy_updated_at
      : "";
    const changed = workspace.proof_capability_policy.updated_at !== expectedPolicyUpdatedAt;
    emitProofCapabilityPolicyPersistenceTelemetry({
      customer_id: customer.lift_customer_id,
      operation: "customer_default_save",
      outcome: changed ? "success" : "idempotent",
      changed,
      duration_ms: Date.now() - startedAt
    });
    res.json({
      ...workspace,
      primary_target: await getTarget(workspace.primary_target_id),
      proof_access_revoked_count: 0
    });
  } catch (error) {
    const failure = proofCapabilityPolicyPersistenceFailure(error);
    emitProofCapabilityPolicyPersistenceTelemetry({
      customer_id: req.params.liftCustomerId,
      operation: "customer_default_save",
      outcome: failure.outcome,
      changed: false,
      duration_ms: Date.now() - startedAt
    });
    res.status(failure.status).json({
      code: failure.code,
      error: failure.message
    });
  }
});

app.put("/api/customers/:liftCustomerId/proof-capability-policy/orders/:orderNumber", async (req, res) => {
  const startedAt = Date.now();
  const orderNumber = req.params.orderNumber.trim().toUpperCase();
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const authUser = res.locals.authUser as { uid?: unknown } | undefined;
    const actorId = typeof authUser?.uid === "string" ? authUser.uid : "local-operator";
    const patch = req.body as Partial<CustomerProofOrderOverride> & {
      expected_policy_updated_at?: unknown;
    };
    const workspace = await upsertCustomerProofOrderOverride(
      customer,
      req.params.orderNumber,
      {
        access_mode: patch.access_mode as CustomerProofOrderOverride["access_mode"],
        review_experience: patch.review_experience as CustomerProofOrderOverride["review_experience"]
      },
      actorId,
      typeof patch.expected_policy_updated_at === "string"
        ? patch.expected_policy_updated_at
        : ""
    );
    const expectedPolicyUpdatedAt = typeof patch.expected_policy_updated_at === "string"
      ? patch.expected_policy_updated_at
      : "";
    const changed = workspace.proof_capability_policy.updated_at !== expectedPolicyUpdatedAt;
    emitProofCapabilityPolicyPersistenceTelemetry({
      customer_id: customer.lift_customer_id,
      order_number: orderNumber,
      operation: "order_override_save",
      outcome: changed ? "success" : "idempotent",
      changed,
      duration_ms: Date.now() - startedAt
    });
    res.json({
      ...workspace,
      primary_target: await getTarget(workspace.primary_target_id),
      proof_access_revoked_count: 0
    });
  } catch (error) {
    const failure = proofCapabilityPolicyPersistenceFailure(error);
    emitProofCapabilityPolicyPersistenceTelemetry({
      customer_id: req.params.liftCustomerId,
      order_number: orderNumber,
      operation: "order_override_save",
      outcome: failure.outcome,
      changed: false,
      duration_ms: Date.now() - startedAt
    });
    res.status(failure.status).json({
      code: failure.code,
      error: failure.message
    });
  }
});

app.delete("/api/customers/:liftCustomerId/proof-capability-policy/orders/:orderNumber", async (req, res) => {
  const startedAt = Date.now();
  const orderNumber = req.params.orderNumber.trim().toUpperCase();
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const authUser = res.locals.authUser as { uid?: unknown } | undefined;
    const actorId = typeof authUser?.uid === "string" ? authUser.uid : "local-operator";
    const workspace = await removeCustomerProofOrderOverride(
      customer,
      req.params.orderNumber,
      actorId,
      typeof req.body?.expected_policy_updated_at === "string"
        ? req.body.expected_policy_updated_at
        : ""
    );
    const expectedPolicyUpdatedAt = typeof req.body?.expected_policy_updated_at === "string"
      ? req.body.expected_policy_updated_at
      : "";
    const changed = workspace.proof_capability_policy.updated_at !== expectedPolicyUpdatedAt;
    emitProofCapabilityPolicyPersistenceTelemetry({
      customer_id: customer.lift_customer_id,
      order_number: orderNumber,
      operation: "order_override_remove",
      outcome: changed ? "success" : "idempotent",
      changed,
      duration_ms: Date.now() - startedAt
    });
    res.json({
      ...workspace,
      primary_target: await getTarget(workspace.primary_target_id),
      proof_access_revoked_count: 0
    });
  } catch (error) {
    const failure = proofCapabilityPolicyPersistenceFailure(error);
    emitProofCapabilityPolicyPersistenceTelemetry({
      customer_id: req.params.liftCustomerId,
      order_number: orderNumber,
      operation: "order_override_remove",
      outcome: failure.outcome,
      changed: false,
      duration_ms: Date.now() - startedAt
    });
    res.status(failure.status).json({
      code: failure.code,
      error: failure.message
    });
  }
});

app.get("/api/customers/:liftCustomerId/product-mappings", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    res.json({
      product_mappings: await listProductMappings(customer)
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Product mapping load failed."
    });
  }
});

app.post("/api/customers/:liftCustomerId/product-mappings/replacement-preview", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    res.json({
      preview: await previewProductMappingReplacement(customer, {
        output_route_id: String(req.body?.output_route_id ?? ""),
        source_file_name: String(req.body?.source_file_name ?? ""),
        clear_existing_assignments: req.body?.clear_existing_assignments !== false,
        product_mappings: (req.body?.product_mappings ?? []) as CustomerProductMapping[]
      })
    });
  } catch (error) {
    const status = error instanceof ProductMappingReplacementValidationError ? 400 : 500;
    res.status(status).json({ error: error instanceof Error ? error.message : "Product-list replacement preview failed." });
  }
});

app.post("/api/customers/:liftCustomerId/product-mappings/replacement-apply", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const authUser = res.locals.authUser as { uid?: unknown } | undefined;
    const workspace = await applyProductMappingReplacement(
      customer,
      {
        output_route_id: String(req.body?.output_route_id ?? ""),
        source_file_name: String(req.body?.source_file_name ?? ""),
        clear_existing_assignments: req.body?.clear_existing_assignments !== false,
        product_mappings: (req.body?.product_mappings ?? []) as CustomerProductMapping[]
      },
      String(req.body?.preview_token ?? ""),
      typeof authUser?.uid === "string" ? authUser.uid : "local-operator"
    );
    res.json({ workspace });
  } catch (error) {
    const status = error instanceof ProductMappingReplacementConflictError
      ? 409
      : error instanceof ProductMappingReplacementValidationError
        ? 400
        : 500;
    res.status(status).json({ error: error instanceof Error ? error.message : "Product-list replacement failed." });
  }
});

app.post("/api/customers/:liftCustomerId/product-mappings/replacement-rollback/:replacementId", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const authUser = res.locals.authUser as { uid?: unknown } | undefined;
    const workspace = await rollbackProductMappingReplacement(
      customer,
      req.params.replacementId,
      typeof authUser?.uid === "string" ? authUser.uid : "local-operator"
    );
    res.json({ workspace });
  } catch (error) {
    const status = error instanceof ProductMappingReplacementConflictError
      ? 409
      : error instanceof ProductMappingReplacementValidationError
        ? 400
        : 500;
    res.status(status).json({ error: error instanceof Error ? error.message : "Product-list replacement rollback failed." });
  }
});

app.get("/api/customers/:liftCustomerId/catalog-presets", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    res.json({
      catalog_presets: await listCatalogPresets(customer)
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Catalog presets load failed."
    });
  }
});

app.put("/api/customers/:liftCustomerId/catalog-presets/:presetId", async (req, res) => {
  const startedAt = Date.now();
  const customerId = req.params.liftCustomerId;
  const presetId = req.params.presetId;
  const outputRouteId = String(req.body?.output_route_id ?? "");
  const correlationId = safeRequestCorrelationId(req.get("x-request-id"));
  try {
    const customer = await findLiftCustomer(customerId);
    const result = await upsertCatalogPreset(
      customer,
      {
        ...(req.body as Partial<LiftCatalogPreset>),
        preset_id: presetId
      },
      typeof req.body?.expected_workspace_updated_at === "string"
        ? req.body.expected_workspace_updated_at
        : null
    );
    emitCatalogPresetPersistenceTelemetry({
      correlation_id: correlationId,
      customer_id: customerId,
      output_route_id: outputRouteId,
      preset_id: presetId,
      operation: "save",
      outcome: "success",
      changed: result.changed,
      duration_ms: Date.now() - startedAt
    });
    res.json({
      catalog_presets: result.workspace.catalog_presets,
      workspace_updated_at: result.workspace.updated_at,
      changed: result.changed
    });
  } catch (error) {
    const failure = catalogPresetPersistenceFailure(error);
    emitCatalogPresetPersistenceTelemetry({
      correlation_id: correlationId,
      customer_id: customerId,
      output_route_id: outputRouteId,
      preset_id: presetId,
      operation: "save",
      outcome: failure.outcome,
      changed: false,
      duration_ms: Date.now() - startedAt
    });
    res.status(failure.status).json({
      code: failure.code,
      error: failure.message,
      external_effects: false
    });
  }
});

app.delete("/api/customers/:liftCustomerId/catalog-presets/:presetId", async (req, res) => {
  const startedAt = Date.now();
  const customerId = req.params.liftCustomerId;
  const presetId = req.params.presetId;
  const outputRouteId = String(req.body?.output_route_id ?? "");
  const correlationId = safeRequestCorrelationId(req.get("x-request-id"));
  try {
    const customer = await findLiftCustomer(customerId);
    const result = await deleteCatalogPreset(customer, presetId, {
      output_route_id: outputRouteId,
      expected_workspace_updated_at:
        typeof req.body?.expected_workspace_updated_at === "string"
          ? req.body.expected_workspace_updated_at
          : null
    });
    emitCatalogPresetPersistenceTelemetry({
      correlation_id: correlationId,
      customer_id: customerId,
      output_route_id: outputRouteId,
      preset_id: presetId,
      operation: "delete",
      outcome: "success",
      changed: result.changed,
      duration_ms: Date.now() - startedAt
    });
    res.json({
      catalog_presets: result.workspace.catalog_presets,
      workspace_updated_at: result.workspace.updated_at,
      changed: result.changed
    });
  } catch (error) {
    const failure = catalogPresetPersistenceFailure(error);
    emitCatalogPresetPersistenceTelemetry({
      correlation_id: correlationId,
      customer_id: customerId,
      output_route_id: outputRouteId,
      preset_id: presetId,
      operation: "delete",
      outcome: failure.outcome,
      changed: false,
      duration_ms: Date.now() - startedAt
    });
    res.status(failure.status).json({
      code: failure.code,
      error: failure.message,
      external_effects: false
    });
  }
});

app.get("/api/lift/unit-catalog", async (req, res) => {
  try {
    res.json({
      units: await listLiftUnitCatalog({
        target_id: req.query.target_id ? String(req.query.target_id) : undefined,
        environment_id: req.query.environment_id ? String(req.query.environment_id) : undefined,
        company_id: req.query.company_id ? String(req.query.company_id) : undefined,
        q: req.query.q ? String(req.query.q) : undefined,
        product_id: req.query.product_id ? String(req.query.product_id) : undefined,
        catalog_id: req.query.catalog_id ? String(req.query.catalog_id) : undefined,
        status: req.query.status ? String(req.query.status) : undefined,
        include_inactive: req.query.include_inactive === "1" || req.query.include_inactive === "true"
      })
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Lift unit catalog load failed."
    });
  }
});

type ProductMappingPersistenceOutcome = "success" | "conflict" | "invalid" | "persistence_uncertain";

function emitProductMappingPersistenceTelemetry(args: {
  correlation_id: string;
  customer_id: string;
  output_route_id: string;
  mapping_id: string;
  outcome: ProductMappingPersistenceOutcome;
  changed: boolean;
  duration_ms: number;
}) {
  console.info(JSON.stringify({
    _aws: {
      Timestamp: Date.now(),
      CloudWatchMetrics: [{
        Namespace: "Pathfinder/ProductMappingPersistence",
        Dimensions: [["Service", "Outcome"]],
        Metrics: [
          { Name: "PersistenceRequest", Unit: "Count" },
          { Name: "PersistenceFailure", Unit: "Count" },
          { Name: "PersistenceDuration", Unit: "Milliseconds" }
        ]
      }]
    },
    event: "product_mapping_persistence_complete",
    service: "pathfinder-api",
    correlation_id: safeRequestCorrelationId(args.correlation_id),
    outcome: args.outcome,
    customer_id_hash: createHash("sha256").update(args.customer_id).digest("hex").slice(0, 16),
    output_route_id_hash: createHash("sha256").update(args.output_route_id).digest("hex").slice(0, 16),
    mapping_id_hash: createHash("sha256").update(args.mapping_id).digest("hex").slice(0, 16),
    table_classes: ["product_mapping"],
    changed: args.changed,
    external_effects: false,
    PersistenceRequest: 1,
    PersistenceFailure: args.outcome === "success" ? 0 : 1,
    PersistenceDuration: Math.max(0, args.duration_ms)
  }));
}

app.put("/api/customers/:liftCustomerId/product-mappings/:mappingId", async (req, res) => {
  const startedAt = Date.now();
  const customerId = req.params.liftCustomerId;
  const mappingId = req.params.mappingId;
  const outputRouteId = String(req.body?.output_route_id ?? "").trim();
  const correlationId = String(req.header("x-correlation-id") ?? req.header("x-request-id") ?? "");
  try {
    const customer = await findLiftCustomer(customerId);
    const result = await updateProductMapping(customer, mappingId, req.body as Partial<CustomerProductMapping>);
    emitProductMappingPersistenceTelemetry({
      correlation_id: correlationId,
      customer_id: customerId,
      output_route_id: result.product_mapping.output_route_id,
      mapping_id: mappingId,
      outcome: "success",
      changed: result.changed,
      duration_ms: Date.now() - startedAt
    });
    res.json({ ...result, external_effects: false });
  } catch (error) {
    const invalid = error instanceof ProductMappingValidationError;
    const conflict = error instanceof WorkspacePersistenceConflictError;
    const outcome: ProductMappingPersistenceOutcome = invalid
      ? "invalid"
      : conflict
        ? "conflict"
        : "persistence_uncertain";
    emitProductMappingPersistenceTelemetry({
      correlation_id: correlationId,
      customer_id: customerId,
      output_route_id: outputRouteId,
      mapping_id: mappingId,
      outcome,
      changed: false,
      duration_ms: Date.now() - startedAt
    });
    res.status(invalid ? 400 : conflict ? 409 : 503).json({
      code: invalid
        ? "product_mapping_invalid"
        : conflict
          ? "product_mapping_save_conflict"
          : "product_mapping_persistence_uncertain",
      error: invalid
        ? error.message
        : conflict
          ? "This product mapping changed while you were approving it. Reload the page before taking another action. No preview or Lift order was created."
          : "Pathfinder could not confirm whether this product mapping was saved. Reload the page before taking another action. No preview or Lift order was created.",
      external_effects: false
    });
  }
});

app.post("/api/customers/:liftCustomerId/product-mappings/bulk", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    res.json({
      product_mappings: await bulkUpsertProductMappings(customer, (req.body?.product_mappings ?? []) as CustomerProductMapping[])
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Bulk product mapping save failed."
    });
  }
});

async function createPreviewJobForRequest(
  liftCustomerId: string,
  body: Record<string, unknown>,
  publicIntake?: ProcessingJobPreview["public_intake"],
  options?: {
    sourceEvidence?: ProcessingJobPreview["source_evidence"];
    sourceDocumentPublications?: ProcessingJobPreview["source_document_publications"];
    referenceProofEvidenceIds?: string[];
    existingJob?: ProcessingJobPreview;
    dryRun?: boolean;
    requestLocalManualPreview?: boolean;
    recovery?: {
      actor_id: string;
      previous_mapping_fingerprint: string;
      next_mapping_fingerprint: string;
    };
    wrikeOrderContext?: {
      contract_number: string;
      artwork_folder_url: string | null;
      task_title?: string;
      root_folder_id?: string;
      campaign_folder_id?: string;
      campaign_name?: string;
      order_attachment_url?: string | null;
      reference_proof_url?: string | null;
    };
  }
) {
    const customer = await findLiftCustomer(liftCustomerId);
    const workspace = await getOrCreateWorkspace(customer);
    const sourceGrid = (body.source_grid ?? sampleSourceGrid) as SourceGrid;
    const sourceSheets = (body.source_sheets ?? sourceSheetsFromGrid(sourceGrid)) as ParsedWorkbookSheet[];
    const requestIncludedParsedRows = Array.isArray(body.parsed_order_rows);
    const parsedOrderRows = (requestIncludedParsedRows
      ? ((body.parsed_order_rows as ParsedSourceRow[]) ?? [])
      : synthesizeParsedRows(sourceGrid)
    ).filter((row) => row.row_type === "order");
    const referenceRows = ((body.reference_rows as ParsedSourceRow[] | undefined) ?? []) as ParsedSourceRow[];
    const incompleteRows = ((body.incomplete_rows as ParsedSourceRow[] | undefined) ?? []) as ParsedSourceRow[];
    if (incompleteRows.length > 0) {
      const first = incompleteRows[0];
      throw Object.assign(
        new Error(
          `${incompleteRows.length} populated workbook row${incompleteRows.length === 1 ? "" : "s"} require a quantity before preview. First issue: ${first.sheet_name}, ${first.section_label}, row ${first.row_number}.`
        ),
        { statusCode: 400 }
      );
    }
    const sourceFileName = String(body.source_file_name ?? "Sample workbook");
    const sheetName = body.sheet_name ? String(body.sheet_name) : null;
    const requestedMethodId = body.import_method_id ? String(body.import_method_id) : null;
    const isAdHocManualImport = requestedMethodId === "ad-hoc";
    const isRequestLocalManualPreview = options?.requestLocalManualPreview === true;
    const existingMethod = requestedMethodId
      ? workspace.import_methods.find((method) => method.import_method_id === requestedMethodId)
      : workspace.import_methods.find((method) => method.import_method_id === "manual-xlsx") ?? workspace.import_methods[0];
    if (!isAdHocManualImport && !existingMethod) {
      throw Object.assign(new Error("The selected Import Method no longer exists. Choose another method and try again."), {
        statusCode: 400
      });
    }
    const requestedOutputRouteId = body.output_route_id ? String(body.output_route_id) : null;
    const outputRoute =
      workspace.output_routes.find((route) =>
        route.output_route_id === (isAdHocManualImport ? requestedOutputRouteId : existingMethod?.output_route_id)
      ) ??
      workspace.output_routes.find((route) => route.output_route_id === workspace.primary_output_route_id) ??
      workspace.output_routes[0];
    if (!outputRoute) {
      throw new Error("No output route is configured for this customer.");
    }
    const mappings = (body.mappings ?? existingMethod?.mappings ?? []) as FieldMapping[];
    const timestamp = new Date().toISOString();
    const method: ImportMethod = {
      ...(existingMethod ?? {
        import_method_id: "ad-hoc",
        name: "Ad-hoc Manual Import",
        type: "Manual upload" as const,
        source: "XLSX" as const,
        status: "Active" as const,
        output_route_id: outputRoute.output_route_id,
        target_id: outputRoute.target_id,
        target_template: outputRoute.output_template,
        template_id: "ad-hoc-manual-import",
        mappings: [],
        source_config: {},
        workbook_sheet_policy: "rows_with_quantity" as const,
        product_resolution_config: createNeutralProductResolutionConfig(),
        product_resolution_overrides: {},
        order_name_resolution_config: createDefaultOrderNameResolutionConfig(),
        ext_id_strategy: "pathfinder_generated" as const,
        public_intake: createDefaultPublicIntakeConfig(),
        last_run_at: null,
        success_rate: null,
        created_at: timestamp,
        updated_at: timestamp
      }),
      mappings,
      product_resolution_config: {
        ...createNeutralProductResolutionConfig(),
        ...(existingMethod?.product_resolution_config ?? {}),
        ...((body.product_resolution_config as Partial<ProductResolutionConfig> | undefined) ?? {})
      },
      product_resolution_overrides: {
        ...(existingMethod?.product_resolution_overrides ?? {}),
        ...((body.product_resolution_overrides as Record<string, ProductResolutionConfig> | undefined) ?? {})
      },
      order_name_resolution_config: normalizeOrderNameResolutionConfig(
        {
          ...(existingMethod?.order_name_resolution_config ?? {}),
          ...((body.order_name_resolution_config as Partial<ImportMethod["order_name_resolution_config"]> | undefined) ?? {})
        },
        existingMethod?.order_name_resolution_config ?? createDefaultOrderNameResolutionConfig()
      ),
      ext_id_strategy:
        body.ext_id_strategy === "pathfinder_generated" || body.ext_id_strategy === "customer_order_id"
          ? body.ext_id_strategy
          : existingMethod?.ext_id_strategy ?? "pathfinder_generated"
    };
    const submitProfile = submitProfileForRoute(outputRoute, body.submit_profile_id ? String(body.submit_profile_id) : undefined);
    const submitCustomer = submitCustomerForProfile(customer, submitProfile);
    const orderRows = parsedOrderRows.length || requestIncludedParsedRows ? parsedOrderRows : synthesizeParsedRows(sourceGrid);
    const mappingRows = orderRows.map((row) => ({
      ...row.values,
      __pathfinder_scope_id: row.scope_id
    }));
    const existingProductMappings = await listProductMappings(customer);
    const productResolutionResults = resolveProductsByScope(
      orderRows,
      existingProductMappings,
      method.product_resolution_config,
      method.product_resolution_overrides,
      outputRoute
    );
    const compactTimestamp = timestamp.replace(/[-:.TZ]/g, "").slice(0, 14);
    const idEntropy = randomBytes(3).toString("hex");
    const jobId = options?.existingJob?.job_id ?? `job_${compactTimestamp}_${idEntropy}`;
    const canonicalOrderId =
      options?.existingJob?.lift_payload.source.pathfinder_canonical_order_id ??
      `co_${compactTimestamp}_${idEntropy}`;
    const seenMappings = productResolutionResults.map((result, index) => {
      const row = orderRows[index];
      const exactExisting = existingProductMappings.find(
        (mapping) =>
          mapping.output_route_id === outputRoute.output_route_id &&
          mapping.source_scope_id === result.source_scope_id &&
          mapping.customer_product_key === result.customer_product_key
      );
      const legacyExisting =
        exactExisting ??
        existingProductMappings.find(
          (mapping) =>
            mapping.output_route_id === outputRoute.output_route_id &&
            !mapping.source_scope_id &&
            mapping.customer_product_key === result.customer_product_key
        );
      const existing =
        exactExisting ??
        (legacyExisting
          ? {
              ...legacyExisting,
              mapping_id: mappingIdFromKey(`${result.source_scope_id}::${result.customer_product_key}`),
              source_scope_id: result.source_scope_id,
              created_at: timestamp
            }
          : null);
      const nextSeenExample = {
        sheet_name: result.source_sheet_name,
        row_number: result.source_row_number,
        description: valueAsString(rowValue(row, "DESCRIPTION")) || null,
        sign_type: valueAsString(rowValue(row, "SIGN TYPE")) || null,
        media_type: valueAsString(rowValue(row, "Media Type")) || null,
        final_width: productDimensionValue(row, "width"),
        final_height: productDimensionValue(row, "height")
      };
      return {
        ...(existing ??
          buildMappingFromRow(
            row,
            method.product_resolution_overrides[row.scope_id] ?? method.product_resolution_config,
            timestamp,
            outputRoute
          )),
        output_route_id: outputRoute.output_route_id,
        source_scope_id: row.scope_id,
        target_id: outputRoute.target_id,
        target_template: outputRoute.output_template,
        product_identifier_type: outputRoute.product_identifier_type,
        product_identifier_value: result.resolved_product_identifier,
        status: result.status,
        lift_unit_number:
          outputRoute.product_identifier_type === "lift_unit_number"
            ? result.resolved_product_identifier
            : existing?.lift_unit_number ?? null,
        lift_product_id:
          outputRoute.product_identifier_type === "lift_product_id"
            ? result.resolved_product_identifier
            : existing?.lift_product_id ?? null,
        product_name: result.product_name,
        last_seen_examples: [
          nextSeenExample,
          ...(existing?.last_seen_examples ?? []).filter(
            (example) =>
              example.sheet_name !== nextSeenExample.sheet_name || example.row_number !== nextSeenExample.row_number
          )
        ].slice(0, 8),
        updated_at: timestamp
      } satisfies CustomerProductMapping;
    });
    const nextProductMappings = options?.dryRun || isRequestLocalManualPreview
      ? seenMappings
      : await bulkUpsertProductMappings(customer, seenMappings);
    const unresolvedProductKeys = new Set(
      productResolutionResults
        .filter((result) => result.status !== "Mapped")
        .map((result) => `${result.source_scope_id}::${result.customer_product_key}`)
    );
    const unresolvedProducts = nextProductMappings.filter(
      (mapping) =>
        mapping.output_route_id === outputRoute.output_route_id &&
        Boolean(mapping.source_scope_id) &&
        unresolvedProductKeys.has(`${mapping.source_scope_id}::${mapping.customer_product_key}`)
    );
    const target = (await getTarget(outputRoute.target_id, false)) as TargetConfig | null;
    if (!target) {
      throw new Error(`Output route target ${outputRoute.target_id} could not be found.`);
    }
    const mappedCanonicalOrder = mapSourceRowsToCanonicalOrder(mappingRows, mappings, {
      customerId: `lift:${customer.lift_customer_id}`,
      customerName: submitCustomer.customer_name,
      customerCrmId: customer.crm_id ?? null,
      destinationCustomerId: submitCustomer.lift_customer_id,
      sourceSystem: method.source === "XLSX" ? "Manual XLSX Upload" : method.source,
      sourceCustomer: customer.customer_name,
      sourceTemplate: method.name,
      targetSystem: target.template
    });
    if (options?.wrikeOrderContext) {
      const workbookContract = mappedCanonicalOrder.order.contract_number?.trim() ?? "";
      if (
        workbookContract &&
        workbookContract.toUpperCase() !== options.wrikeOrderContext.contract_number.toUpperCase()
      ) {
        throw new WrikeIntakeRequestError(
          409,
          "The Wrike Contract Number does not match the qualified workbook order."
        );
      }
      mappedCanonicalOrder.order.contract_number = options.wrikeOrderContext.contract_number;
      mappedCanonicalOrder.order.artwork_folder_url = options.wrikeOrderContext.artwork_folder_url;
      if (options.wrikeOrderContext.order_attachment_url !== undefined) {
        mappedCanonicalOrder.order.order_attachment = options.wrikeOrderContext.order_attachment_url;
      }
      if (options.wrikeOrderContext.reference_proof_url !== undefined) {
        mappedCanonicalOrder.order.reference_proof_url = options.wrikeOrderContext.reference_proof_url;
      }
      mappedCanonicalOrder.source.source_record_id =
        options.sourceEvidence?.task_id ?? mappedCanonicalOrder.source.source_record_id;
    }
    const orderNameResolution = applyOrderNameResolution(
      mappedCanonicalOrder,
      method.order_name_resolution_config
    );
    const canonicalOrder = orderNameResolution.canonical_order;
    if (options?.wrikeOrderContext?.task_title && canonicalOrder.order.order_title) {
      const distinctOrderTitle = wrikeScheduledOrderTitleForTask({
        order_title: canonicalOrder.order.order_title,
        task_title: options.wrikeOrderContext.task_title,
        configured_task_title: normalizeWrikeSourceConfig(method.source_config.wrike).order_task_title
      });
      canonicalOrder.order.order_title = distinctOrderTitle;
      orderNameResolution.result.value = distinctOrderTitle;
    }
    canonicalOrder.lines = canonicalOrder.lines.map((line, index) => ({
      ...line,
      line_kind: orderRows[index]?.line_kind ?? "print",
      unit_number:
        outputRoute.product_identifier_type === "lift_unit_number"
          ? productResolutionResults[index]?.resolved_product_identifier ?? ""
          : line.unit_number ?? "",
      product_id:
        outputRoute.product_identifier_type === "lift_product_id"
          ? productResolutionResults[index]?.resolved_product_identifier ?? line.product_id ?? null
          : line.product_id ?? null,
      product_name: productResolutionResults[index]?.product_name ?? line.product_name,
      customer_sku: productResolutionResults[index]?.customer_product_key ?? line.customer_sku
    }));
    const canonicalValidation = [
      ...validateCanonicalOrder(canonicalOrder, {
        product_identifier_type: outputRoute.product_identifier_type
      }),
      ...validateOrderNameResolution(orderNameResolution.result, method.order_name_resolution_config)
    ];
    const outputTemplate = target.output_templates.find(
      (candidate) => candidate.output_template_id === outputRoute.output_template_id
    );
    const routeLiftConfig = liftConfigForRoute(target, outputRoute);
    const routeEnvironment = routeEnvironmentForTarget(target, outputRoute);
    const preparePreviewPayload = (pathfinderOrderId: string) => {
      const generatedLiftPayload = generateLiftPayload(canonicalOrder, {
        jobId,
        canonicalOrderId,
        pathfinderOrderId,
        extIdStrategy: method.ext_id_strategy
      }, liftDocumentOutputFieldsForRoute(target, outputRoute));
      const rawLiftPayload = applyLiftOrderOutputMappings(
        generatedLiftPayload,
        canonicalOrder,
        outputTemplate?.canonical_mappings ?? []
      );
      const datedLift = prepareLiftOrderDateFormat(
        rawLiftPayload,
        target.lift.order_date_format ?? "MM/DD/YYYY"
      );
      const normalizedLift = applyValueNormalizationToLiftPayload(
        datedLift.payload,
        outputRoute.value_normalization_rules
      );
      const liftPayload = normalizedLift.payload;
      if (options?.existingJob) {
        liftPayload.order.ext_id = options.existingJob.lift_payload.order.ext_id;
        liftPayload.source.pathfinder_job_id = options.existingJob.job_id;
        liftPayload.source.pathfinder_canonical_order_id =
          options.existingJob.lift_payload.source.pathfinder_canonical_order_id;
      }
      const baseLiftValidation = validateLiftPayload(liftPayload, {
        product_identifier_type: outputRoute.product_identifier_type,
        product_identifier_label: outputRoute.product_identifier_label
      });
      const liftValidation = [
        ...(datedLift.validation.length || normalizedLift.validation.length
          ? baseLiftValidation.filter((message) => message.severity !== "PASS")
          : baseLiftValidation),
        ...datedLift.validation,
        ...normalizedLift.validation
      ];
      const unmaskedSubmitRequest = buildLiftSubmitRequest(liftPayload, routeLiftConfig);
      const submitValidation = validateSubmitReadiness(
        unmaskedSubmitRequest,
        liftPayload,
        submitProfile,
        outputRoute
      );
      const submitRequest = maskLiftSubmitRequest(unmaskedSubmitRequest);
      const submitIntegrity = buildSubmitIntegritySnapshot({
        payload: liftPayload,
        submit_request_masked: submitRequest,
        source_document_publications: options?.sourceDocumentPublications,
        json_artwork_binding: options?.existingJob?.json_artwork_binding,
        prepaid_submit_binding: options?.existingJob?.prepaid_submit_binding,
        reviewed_at: timestamp
      });
      return {
        liftPayload,
        liftValidation,
        submitValidation,
        unmaskedSubmitRequest,
        submitRequest,
        submitIntegrity
      };
    };

    if (isRequestLocalManualPreview) {
      const preflight = preparePreviewPayload("PFLOCALPREVIEW");
      const preflightFailures = [
        ...canonicalValidation,
        ...preflight.liftValidation,
        ...preflight.submitValidation
      ].filter((message) => message.severity === "FAIL");
      if (unresolvedProducts.length > 0 || preflightFailures.length > 0) {
        const firstFailure = preflightFailures[0];
        const message = unresolvedProducts.length > 0
          ? `${unresolvedProducts.length} product mapping${unresolvedProducts.length === 1 ? " is" : "s are"} required before creating this preview.`
          : firstFailure?.message ?? "This order needs correction before a preview can be created.";
        throw Object.assign(new Error(message), { statusCode: 400 });
      }
    }

    const pathfinderOrderId =
      options?.existingJob?.pathfinder_order_id ??
      (isRequestLocalManualPreview
        ? createUnreservedPathfinderOrderNumberCandidate()
        : await reservePathfinderOrderNumber());
    const preparedPreview = preparePreviewPayload(pathfinderOrderId);
    const {
      liftPayload,
      liftValidation,
      submitValidation,
      unmaskedSubmitRequest,
      submitRequest,
      submitIntegrity
    } = preparedPreview;
    const allMessages = [...canonicalValidation, ...liftValidation, ...submitValidation];
    const jobState: ProcessingJobPreview["state"] = unresolvedProducts.length
      ? "Needs Mapping"
      : allMessages.some((message) => message.severity === "FAIL")
        ? "Failed"
        : "Ready";
    const submitCertification = buildSubmitCertification({
      state: jobState,
      canonicalValidation,
      liftValidation,
      submitValidation,
      unresolvedProducts,
      request: unmaskedSubmitRequest,
      payload: liftPayload,
      profile: submitProfile,
      route: outputRoute,
      environment: routeEnvironment
    });
    let recoveryAuditEntry: JobRecoveryAuditEntry | null = null;
    if (options?.existingJob && options.recovery && options.sourceEvidence) {
      const message =
        jobState === "Ready"
          ? "Product mappings were checked again. This job is ready for review; no Lift order was created or retried."
          : jobState === "Needs Mapping"
            ? `Product mappings were checked again. ${unresolvedProducts.length} product mapping${unresolvedProducts.length === 1 ? " is" : "s are"} still needed; no Lift order was created or retried.`
            : "Product mappings were checked again. This job still needs review; no Lift order was created or retried.";
      recoveryAuditEntry = {
        recovery_id: `recovery_${timestamp.replace(/[-:.TZ]/g, "")}_${randomBytes(3).toString("hex")}`,
        action: "product_mappings_re_evaluated",
        source: "operator",
        actor_id: options.recovery.actor_id,
        created_at: timestamp,
        previous_state: options.existingJob.state,
        next_state: jobState,
        previous_unresolved_count: options.existingJob.unresolved_products.length,
        next_unresolved_count: unresolvedProducts.length,
        source_evidence_id: options.sourceEvidence.evidence_id,
        source_task_id: options.sourceEvidence.task_id,
        previous_mapping_fingerprint: options.recovery.previous_mapping_fingerprint,
        next_mapping_fingerprint: options.recovery.next_mapping_fingerprint,
        message
      };
    }
    let job: ProcessingJobPreview = {
      job_id: jobId,
      pathfinder_order_id: pathfinderOrderId,
      customer_id: customer.lift_customer_id,
      customer_name: customer.customer_name,
      source_customer_id: customer.lift_customer_id,
      source_customer_name: customer.customer_name,
      submit_customer_id: submitCustomer.lift_customer_id,
      submit_customer_name: submitCustomer.customer_name,
      submit_profile_id: submitProfile.profile_id,
      submit_profile_name: submitProfile.name,
      submit_mode: submitProfile.mode,
      sandbox: submitProfile.mode === "sandbox_customer",
      import_method_id: method.import_method_id,
      import_method_name: method.name,
      output_route_id: outputRoute.output_route_id,
      output_route_name: outputRoute.name,
      target_order_number: options?.existingJob?.target_order_number ?? null,
      target_order_lookup_url: options?.existingJob?.target_order_lookup_url ?? null,
      target_order_association_history:
        options?.existingJob?.target_order_association_history ?? [],
      wrike_status_writebacks: options?.existingJob?.wrike_status_writebacks ?? [],
      scheduled_wrike_intake: options?.existingJob?.scheduled_wrike_intake ?? null,
      state: jobState,
      source_file_name: sourceFileName,
      sheet_name: sheetName,
      source_grid: sourceGrid,
      source_sheets: sourceSheets,
      parsed_order_rows: orderRows,
      reference_rows: referenceRows,
      mappings,
      manual_preview_basis: isRequestLocalManualPreview
        ? {
            mode: "request_local",
            mappings,
            product_resolution_config: method.product_resolution_config,
            product_resolution_overrides: method.product_resolution_overrides,
            order_name_resolution_config: method.order_name_resolution_config,
            ext_id_strategy: method.ext_id_strategy,
            captured_at: timestamp
          }
        : options?.existingJob?.manual_preview_basis ?? null,
      product_resolution_results: productResolutionResults,
      order_name_resolution_result: orderNameResolution.result,
      unresolved_products: unresolvedProducts,
      canonical_order: canonicalOrder,
      canonical_validation: canonicalValidation,
      lift_payload: liftPayload,
      lift_validation: [...liftValidation, ...submitValidation],
      submit_certification: submitCertification,
      submit_integrity: submitIntegrity,
      submit_request_masked: submitRequest,
      created_at: options?.existingJob?.created_at ?? timestamp,
      updated_at: timestamp,
      archived_at: options?.existingJob?.archived_at ?? null,
      archived_by_email: options?.existingJob?.archived_by_email ?? null,
      public_intake: publicIntake ?? options?.existingJob?.public_intake ?? null,
      source_evidence: options?.sourceEvidence ?? options?.existingJob?.source_evidence ?? null,
      source_order_last_seen_at: options?.existingJob?.source_order_last_seen_at ?? null,
      source_order_history: options?.existingJob?.source_order_history ?? [],
      source_order_impact: options?.existingJob?.source_order_impact,
      source_order_review_dispositions:
        options?.existingJob?.source_order_review_dispositions ?? [],
      source_document_publications:
        options?.sourceDocumentPublications ??
        options?.existingJob?.source_document_publications ??
        [],
      json_artwork_binding: options?.existingJob?.json_artwork_binding,
      json_intake_binding: options?.existingJob?.json_intake_binding,
      prepaid_submit_binding: options?.existingJob?.prepaid_submit_binding,
      recovery_audit: recoveryAuditEntry
        ? [recoveryAuditEntry, ...(options?.existingJob?.recovery_audit ?? [])].slice(0, 50)
        : options?.existingJob?.recovery_audit ?? []
    };
    if (options?.sourceEvidence) {
      const referenceProofEvidenceIds = options.referenceProofEvidenceIds ??
        (options.sourceDocumentPublications ?? [])
          .filter((publication) => publication.document_role === "reference_proof")
          .flatMap((publication) => publication.source_evidence_ids ?? [publication.evidence_id]);
      job = {
        ...job,
        source_order_last_seen_at: timestamp,
        source_order_impact: buildWrikeSourceOrderImpact({
          payload: job.lift_payload,
          workbook_sha256: options.sourceEvidence.evidence_sha256,
          reference_proof_evidence_ids: referenceProofEvidenceIds
        })
      };
      job = appendWrikeSourceOrderHistory(job, {
        action: options.existingJob ? "source_version_prepared" : "source_order_created",
        sourceEvidence: options.sourceEvidence,
        referenceProofEvidenceIds,
        message: options.existingJob
          ? "Pathfinder prepared an updated source version inside this order record. No additional Pathfinder job was created."
          : "Pathfinder created this order record from the qualified Wrike Placard Order."
      });
    }
    if (options?.dryRun) {
      return {
        job,
        workspace: {
          ...workspace,
          primary_target: maskTargetConfig(target)
        }
      };
    }
    const nextWorkspace = await persistPreviewJob(customer, job, method, {
      persistMethod: !isRequestLocalManualPreview && !isAdHocManualImport && !options?.existingJob,
      reserveOrderIdAtomically: isRequestLocalManualPreview && !options?.existingJob
    });

    return {
      job,
      workspace: {
        ...nextWorkspace,
        primary_target: maskTargetConfig(target)
      }
    };
}

app.post("/api/customers/:liftCustomerId/jobs/preview", async (req, res) => {
  try {
    res.json(await createPreviewJobForRequest(
      req.params.liftCustomerId,
      req.body as Record<string, unknown>,
      undefined,
      { requestLocalManualPreview: true }
    ));
  } catch (error) {
    const requestedStatus =
      error && typeof error === "object" && "statusCode" in error && typeof error.statusCode === "number"
        ? error.statusCode
        : 500;
    const statusCode = [400, 409, 503].includes(requestedStatus) ? requestedStatus : 500;
    res.status(statusCode).json({
      error: error instanceof Error ? error.message : "Preview job failed."
    });
  }
});

app.get("/api/jobs", async (_req, res) => {
  const jobs = await listJobs();
  const snapshots = await listWrikeOperationsSnapshots();
  const latestSchedulerSnapshot = snapshots.find(
    (entry) =>
      entry.customer_id === wrikeScheduledIntakeConfig.customer_id &&
      entry.import_method_id === wrikeScheduledIntakeConfig.import_method_id &&
      entry.snapshot.source === "scheduled"
  )?.snapshot;
  const latestCycle = latestSchedulerSnapshot
    ? {
        checked_at: latestSchedulerSnapshot.checked_at,
        prepared_count: latestSchedulerSnapshot.prepared_count,
        submitted_count: latestSchedulerSnapshot.scheduled_submit.submitted_count,
        candidate_failure_count: latestSchedulerSnapshot.candidate_failures.length,
        failed_count: latestSchedulerSnapshot.failed_count,
        scheduled_submit_failed_count: latestSchedulerSnapshot.scheduled_submit.failed_count
      }
    : null;
  const jobList = buildJobListPage(await sourceOrderJobProjectionWithStatus(jobs));
  res.json({
    jobs: jobList.items,
    jobs_page: jobList.page,
    wrike_operations_snapshots: snapshots,
    scheduled_submission_health: buildScheduledSubmissionHealth(
      wrikeScheduledIntakeConfig,
      jobs,
      latestCycle,
      new Date().toISOString()
    )
  });
});

app.get("/api/customers/:liftCustomerId/jobs/:jobId", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const job = await getJob(customer, req.params.jobId);

    if (!job) {
      res.status(404).json({
        error: "Preview job not found."
      });
      return;
    }

    const jobs = await listJobs();
    res.json({
      job: await sourceOrderJobDetail(job, jobs),
      submit_attempts: await listSubmitAttemptsForJob(customer, req.params.jobId)
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Job detail failed."
    });
  }
});

app.post(
  "/api/customers/:liftCustomerId/jobs/:jobId/source-order-reviews/:eventId/disposition",
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const customer = await findLiftCustomer(req.params.liftCustomerId);
      const disposition = valueAsString(req.body?.disposition).trim();
      if (!["no_lift_update_needed", "resolved"].includes(disposition)) {
        res.status(400).json({ error: "Choose No Lift update needed or Mark reviewed." });
        return;
      }
      const actorId =
        typeof res.locals.authUser?.email === "string" && res.locals.authUser.email.trim()
          ? res.locals.authUser.email.trim().toLowerCase()
          : "authenticated-operator";
      const result = await recordWrikeSourceOrderReviewDisposition(customer, {
        job_id: req.params.jobId,
        event_id: req.params.eventId,
        disposition: disposition as "no_lift_update_needed" | "resolved",
        actor_id: actorId,
        note: typeof req.body?.note === "string" ? req.body.note : null
      });
      if (!result) {
        res.status(404).json({ error: "Preview job not found." });
        return;
      }
      const jobs = await listJobs();
      const job = await sourceOrderJobDetail(result.job, jobs);
      console.info(JSON.stringify({
        _aws: {
          Timestamp: Date.parse(result.disposition.created_at) || Date.now(),
          CloudWatchMetrics: [{
            Namespace: "Pathfinder/WrikeSourceOrders",
            Dimensions: [["Service", "Operation", "Disposition"]],
            Metrics: [{ Name: "DispositionRecorded", Unit: "Count" }]
          }]
        },
        event: "source_order_review_disposition_recorded",
        service: "pathfinder-api",
        operation: "source_order_review_disposition",
        Service: "pathfinder-api",
        Operation: "source_order_review_disposition",
        Disposition: result.disposition.disposition,
        disposition_id: result.disposition.disposition_id,
        source_event_id: result.disposition.event_id,
        customer_id: customer.lift_customer_id,
        job_id: result.job.job_id,
        source_task_id: result.job.source_evidence?.task_id ?? null,
        disposition: result.disposition.disposition,
        actor_id: result.disposition.actor_id,
        reused: result.reused,
        lift_actions: false,
        wrike_writes: false,
        DispositionRecorded: result.reused ? 0 : 1
      }));
      res.status(result.reused ? 200 : 201).json({
        job,
        disposition: result.disposition,
        reused: result.reused,
        message:
          result.disposition.disposition === "no_lift_update_needed"
            ? "Review saved. No Lift update is needed, and no Lift or Wrike action occurred."
            : "Review saved. No Lift or Wrike action occurred.",
        lift_actions: false,
        wrike_writes: false
      });
    } catch (error) {
      if (error instanceof WrikeSourceOrderReviewConflictError) {
        res.status(409).json({ error: error.message });
        return;
      }
      res.status(500).json({
        error: "The source review could not be saved. No Lift or Wrike action occurred."
      });
    }
  }
);

app.post(
  "/api/customers/:liftCustomerId/jobs/:jobId/re-evaluate-mappings",
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const customer = await findLiftCustomer(req.params.liftCustomerId);
      const existingJob = await getJob(customer, req.params.jobId);
      if (!existingJob) {
        res.status(404).json({ error: "Preview job not found." });
        return;
      }
      if (existingJob.source_evidence?.provider !== "wrike") {
        res.status(400).json({
          error: "Only a job created from Wrike intake can be checked this way."
        });
        return;
      }

      const siblingJobs = findWrikeSourceTaskSiblingJobs({
        current: existingJob,
        jobs: await listJobs()
      });
      const attemptsByJobId = new Map<string, SubmitAttempt[]>();
      for (const job of [existingJob, ...siblingJobs]) {
        attemptsByJobId.set(job.job_id, await listSubmitAttemptsForJob(customer, job.job_id));
      }
      const blockReason = wrikeMappingReevaluationBlockReason({
        current: existingJob,
        siblings: siblingJobs,
        attemptsByJobId
      });
      if (blockReason) {
        res.status(409).json({
          error: blockReason,
          reconciliation_required: true,
          lift_order_created: false,
          uncertain_lift_retry_allowed: false
        });
        return;
      }

      const workspace = await getOrCreateWorkspace(customer);
      const method = workspace.import_methods.find(
        (candidate) => candidate.import_method_id === existingJob.import_method_id
      );
      const outputRoute = workspace.output_routes.find(
        (candidate) => candidate.output_route_id === existingJob.output_route_id
      );
      if (!method || method.source !== "Wrike" || method.status !== "Active") {
        res.status(409).json({
          error: "Reactivate the original Wrike Import Method before checking this job again."
        });
        return;
      }
      if (!outputRoute || outputRoute.status !== "Active") {
        res.status(409).json({
          error: "Reactivate the original Output Route before checking this job again."
        });
        return;
      }
      const contractNumber = valueAsString(existingJob.canonical_order.order.contract_number).trim();
      if (!contractNumber) {
        res.status(409).json({
          error: "The original Wrike Contract Number is missing. Review the source evidence before continuing."
        });
        return;
      }
      const optionalUrl = (value: unknown) => valueAsString(value).trim() || null;
      const wrikeOrderContext = {
        contract_number: contractNumber,
        artwork_folder_url: optionalUrl(existingJob.canonical_order.order.artwork_folder_url),
        order_attachment_url: optionalUrl(existingJob.lift_payload.order.order_attachment),
        reference_proof_url: optionalUrl(existingJob.lift_payload.order.reference_proof_url)
      };
      const currentProductMappings = await listProductMappings(customer);
      const previousFingerprint = existingJob.source_evidence.import_method_fingerprint;
      const nextFingerprint = wrikeEvidenceFingerprint(
        method,
        outputRoute,
        currentProductMappings,
        wrikeOrderContext
      );
      if (previousFingerprint === nextFingerprint) {
        res.json({
          job: existingJob,
          changed: false,
          message: "This job already reflects the current product mappings. No Lift order was created or retried.",
          lift_order_created: false,
          uncertain_lift_retry_allowed: false
        });
        return;
      }

      const actorId =
        typeof res.locals.authUser?.email === "string" && res.locals.authUser.email.trim()
          ? res.locals.authUser.email.trim().toLowerCase()
          : "authenticated-operator";
      const sourceEvidence = {
        ...existingJob.source_evidence,
        import_method_fingerprint: nextFingerprint
      };
      const result = await createPreviewJobForRequest(
        customer.lift_customer_id,
        {
          source_grid: existingJob.source_grid,
          source_sheets: existingJob.source_sheets,
          parsed_order_rows: existingJob.parsed_order_rows,
          reference_rows: existingJob.reference_rows,
          incomplete_rows: [],
          source_file_name: existingJob.source_file_name,
          sheet_name: existingJob.sheet_name,
          import_method_id: method.import_method_id
        },
        existingJob.public_intake,
        {
          sourceEvidence,
          sourceDocumentPublications: existingJob.source_document_publications,
          wrikeOrderContext,
          existingJob,
          recovery: {
            actor_id: actorId,
            previous_mapping_fingerprint: previousFingerprint,
            next_mapping_fingerprint: nextFingerprint
          }
        }
      );
      if (
        result.job.job_id !== existingJob.job_id ||
        result.job.pathfinder_order_id !== existingJob.pathfinder_order_id ||
        result.job.lift_payload.source.pathfinder_canonical_order_id !==
          existingJob.lift_payload.source.pathfinder_canonical_order_id ||
        result.job.lift_payload.order.ext_id !== existingJob.lift_payload.order.ext_id ||
        result.job.source_evidence?.task_id !== existingJob.source_evidence.task_id
      ) {
        throw new Error("Wrike mapping recovery identity invariant failed.");
      }
      const auditEntry = result.job.recovery_audit?.[0];
      console.info(
        JSON.stringify({
          event: "wrike_product_mappings_re_evaluated",
          recovery_id: auditEntry?.recovery_id ?? null,
          actor_id: actorId,
          customer_id: customer.lift_customer_id,
          job_id: result.job.job_id,
          source_task_id: result.job.source_evidence?.task_id ?? null,
          previous_state: existingJob.state,
          next_state: result.job.state,
          previous_unresolved_count: existingJob.unresolved_products.length,
          next_unresolved_count: result.job.unresolved_products.length,
          lift_order_created: false,
          uncertain_lift_retry_allowed: false
        })
      );
      res.json({
        job: result.job,
        changed: true,
        audit_entry: auditEntry,
        message:
          auditEntry?.message ??
          "Product mappings were checked again. No Lift order was created or retried.",
        lift_order_created: false,
        uncertain_lift_retry_allowed: false
      });
    } catch (error) {
      const statusCode =
        error && typeof error === "object" && "statusCode" in error && error.statusCode === 400
          ? 400
          : 500;
      res.status(statusCode).json({
        error:
          statusCode === 400 && error instanceof Error
            ? error.message
            : "The job could not be checked again. No Lift order was created or retried.",
        lift_order_created: false,
        uncertain_lift_retry_allowed: false
      });
    }
  }
);

app.patch("/api/customers/:liftCustomerId/jobs/:jobId/archive", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const job = await getJob(customer, req.params.jobId);

    if (!job) {
      res.status(404).json({ error: "Preview job not found." });
      return;
    }

    const archived = req.body?.archived !== false;
    const result = await setJobsArchived(
      customer,
      [job.job_id],
      archived,
      typeof res.locals.authUser?.email === "string" ? res.locals.authUser.email : null
    );

    res.json({
      job: result.jobs[0],
      jobs: result.workspace.jobs,
      archived
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Job archive update failed."
    });
  }
});

app.post("/api/customers/:liftCustomerId/jobs/archive", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const requestedJobIds: unknown[] = Array.isArray(req.body?.job_ids) ? req.body.job_ids : [];
    const jobIds = Array.from(
      new Set<string>(
        requestedJobIds.reduce<string[]>((result, jobId) => {
          if (typeof jobId === "string" && jobId.trim()) {
            result.push(jobId.trim());
          }
          return result;
        }, [])
      )
    );

    if (!jobIds.length || jobIds.length > 100) {
      res.status(400).json({ error: "Choose between one and 100 jobs." });
      return;
    }

    const customerJobIds = new Set(
      (await listJobs())
        .filter((job) => job.customer_id === customer.lift_customer_id)
        .map((job) => job.job_id)
    );
    const missingJobIds = jobIds.filter((jobId) => !customerJobIds.has(jobId));
    if (missingJobIds.length) {
      res.status(404).json({
        error: "One or more selected jobs could not be found.",
        missing_job_ids: missingJobIds
      });
      return;
    }

    const archived = req.body?.archived !== false;
    const result = await setJobsArchived(
      customer,
      jobIds,
      archived,
      typeof res.locals.authUser?.email === "string" ? res.locals.authUser.email : null
    );

    res.json({
      updated_jobs: result.jobs,
      jobs: result.workspace.jobs,
      archived
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Bulk job archive update failed."
    });
  }
});

async function liftOrderAssociationContext(liftCustomerId: string, jobId: string) {
  const customer = await findLiftCustomer(liftCustomerId);
  const job = await getJob(customer, jobId);
  if (!job) return { customer, error: "Preview job not found.", errorStatus: 404 as const };
  const workspace = await getOrCreateWorkspace(customer);
  const route = workspace.output_routes.find((candidate) => candidate.output_route_id === job.output_route_id);
  const target = route ? ((await getTarget(route.target_id, false)) as TargetConfig | null) : null;
  if (!route || !target) {
    return { customer, job, error: "Job output route or target could not be found.", errorStatus: 409 as const };
  }
  return { customer, job, workspace, route, target };
}

function liftOrderAssociationConfirmation(currentOrderNumber: string | null, nextOrderNumber: string) {
  return currentOrderNumber
    ? `REPLACE ${currentOrderNumber} WITH ${nextOrderNumber}`
    : `LINK ${nextOrderNumber}`;
}

async function scheduledUncertainAssociationVerification(args: {
  context: Exclude<Awaited<ReturnType<typeof liftOrderAssociationContext>>, { error: string }>;
  orderNumber: string;
  verified: Awaited<ReturnType<typeof verifyLiftOrderAssociation>>;
  expectedAttemptId?: string | null;
}) {
  if (
    args.context.job.target_order_number?.trim() ||
    args.context.job.scheduled_wrike_intake?.source !== "scheduled_polling"
  ) {
    return null;
  }
  const attempts = await listSubmitAttemptsForJob(args.context.customer, args.context.job.job_id);
  const transportAttempts = attempts.filter(
    (attempt) => !["Blocked", "Gate Locked"].includes(attempt.state)
  );
  if (!transportAttempts.length) return null;
  const attempt = selectScheduledUncertainAttempt({
    job: args.context.job,
    attempts,
    expected_attempt_id: args.expectedAttemptId
  });
  const providerCompanyId =
    args.context.route.company_id ??
    routeEnvironmentForTarget(args.context.target, args.context.route)?.headers.Company ??
    args.context.target.lift.headers.Company;
  const strict = verifyScheduledUncertainProviderOrder({
    job: args.context.job,
    attempt,
    order_number: args.orderNumber,
    provider_payload: args.verified.lookup.payload,
    provider_company_id: providerCompanyId,
    expected_order_type:
      valueAsString(args.context.job.lift_payload.order.order_type).trim() ||
      args.context.target.output_templates
        .find((candidate) => candidate.output_template_id === args.context.route.output_template_id)
        ?.name.replace(/^Lift\s+/i, "").trim() ||
      args.context.route.output_template.replace(/^Lift\s+/i, ""),
    fetched_at: args.verified.lookup.fetched_at
  });
  const verification: LiftOrderAssociationVerification = {
    order_number: strict.order_number,
    customer_id: strict.customer_id,
    customer_name: strict.customer_name,
    order_title: strict.order_title,
    contract_number: strict.contract_number,
    created_by: strict.created_by,
    order_status: strict.order_status,
    line_count: strict.line_count,
    fetched_at: strict.fetched_at,
    external_order_id: strict.external_order_id,
    company_id: strict.company_id,
    po_number: strict.po_number,
    order_type: strict.order_type,
    line_fingerprint: strict.line_fingerprint,
    submit_attempt_id: strict.submit_attempt_id,
    request_fingerprint: strict.request_fingerprint
  };
  return { attempt, verification };
}

function uncertainReconciliationConfirmation(attemptId: string, orderNumber: string) {
  return `RECONCILE ${attemptId} TO ${orderNumber}`.toUpperCase();
}

app.post("/api/customers/:liftCustomerId/jobs/:jobId/lift-order-association/verify", async (req, res) => {
  try {
    const context = await liftOrderAssociationContext(req.params.liftCustomerId, req.params.jobId);
    if ("error" in context) {
      res.status(context.errorStatus ?? 500).json({ error: context.error });
      return;
    }
    const orderNumber = normalizeLiftAssociationOrderNumber(req.body?.order_number);
    if (!orderNumber) {
      res.status(400).json({ error: "Enter a valid Lift order number." });
      return;
    }
    const verified = await verifyLiftOrderAssociation({
      job: context.job,
      target: context.target,
      route: context.route,
      orderNumber
    });
    const scheduledReconciliation = await scheduledUncertainAssociationVerification({
      context,
      orderNumber,
      verified
    });
    const currentOrderNumber = normalizeLiftAssociationOrderNumber(context.job.target_order_number);
    res.json({
      verification: scheduledReconciliation?.verification ?? verified.verification,
      warnings: scheduledReconciliation ? [] : verified.warnings,
      current_order_number: currentOrderNumber,
      replacing_existing_order: Boolean(currentOrderNumber && currentOrderNumber !== orderNumber),
      already_linked: currentOrderNumber === orderNumber,
      required_confirmation: scheduledReconciliation
        ? uncertainReconciliationConfirmation(scheduledReconciliation.attempt.attempt_id, orderNumber)
        : liftOrderAssociationConfirmation(currentOrderNumber, orderNumber),
      reconciliation_attempt_id: scheduledReconciliation?.attempt.attempt_id ?? null,
      association_mode: scheduledReconciliation
        ? "scheduled_uncertain_reconciliation"
        : "manual_verified"
    });
  } catch (error) {
    res.status(error instanceof ScheduledUncertainReconciliationError ? 409 : 502).json({
      error: error instanceof Error ? error.message : "Lift order verification failed."
    });
  }
});

app.post("/api/customers/:liftCustomerId/jobs/:jobId/lift-order-association", async (req, res) => {
  try {
    const context = await liftOrderAssociationContext(req.params.liftCustomerId, req.params.jobId);
    if ("error" in context) {
      res.status(context.errorStatus ?? 500).json({ error: context.error });
      return;
    }
    const orderNumber = normalizeLiftAssociationOrderNumber(req.body?.order_number);
    if (!orderNumber) {
      res.status(400).json({ error: "Enter a valid Lift order number." });
      return;
    }
    const currentOrderNumber = normalizeLiftAssociationOrderNumber(context.job.target_order_number);
    const expectedCurrentOrderNumber = normalizeLiftAssociationOrderNumber(req.body?.expected_current_order_number);
    if (currentOrderNumber !== expectedCurrentOrderNumber) {
      res.status(409).json({ error: "The Lift order association changed. Refresh and verify the order again." });
      return;
    }
    const requiredConfirmation = liftOrderAssociationConfirmation(currentOrderNumber, orderNumber);
    const expectedReconciliationAttemptId = valueAsString(
      req.body?.reconciliation_attempt_id
    ).trim();
    const verified = await verifyLiftOrderAssociation({
      job: context.job,
      target: context.target,
      route: context.route,
      orderNumber
    });
    const scheduledReconciliation = await scheduledUncertainAssociationVerification({
      context,
      orderNumber,
      verified,
      expectedAttemptId: expectedReconciliationAttemptId || null
    });
    if (scheduledReconciliation && !expectedReconciliationAttemptId) {
      res.status(409).json({
        error: "The exact uncertain submit attempt must be verified again before association."
      });
      return;
    }
    const exactRequiredConfirmation = scheduledReconciliation
      ? uncertainReconciliationConfirmation(scheduledReconciliation.attempt.attempt_id, orderNumber)
      : requiredConfirmation;
    if (valueAsString(req.body?.confirmation).trim().toUpperCase() !== exactRequiredConfirmation) {
      res.status(400).json({ error: `Enter ${exactRequiredConfirmation} to confirm this association.` });
      return;
    }
    const result = await associateJobWithLiftOrder(context.customer, {
      job_id: context.job.job_id,
      order_number: orderNumber,
      expected_current_order_number: currentOrderNumber,
      linked_by_email: typeof res.locals.authUser?.email === "string" ? res.locals.authUser.email : null,
      reason: valueAsString(req.body?.reason),
      verification: scheduledReconciliation?.verification ?? verified.verification,
      source: scheduledReconciliation
        ? "scheduled_uncertain_reconciliation"
        : "manual_verified",
      expected_uncertain_attempt: scheduledReconciliation
        ? {
            attempt_id: scheduledReconciliation.attempt.attempt_id,
            idempotency_key: scheduledReconciliation.attempt.idempotency_key,
            request_fingerprint:
              scheduledReconciliation.attempt.request_fingerprint?.trim() || null
          }
        : null
    });
    if (!result) {
      res.status(404).json({ error: "Preview job not found." });
      return;
    }

    orderSnapshotResponseCache.delete(`${context.customer.lift_customer_id}:${context.job.job_id}`);
    const attempts = await listSubmitAttemptsForJob(context.customer, context.job.job_id);
    let statusLinksRebound = 0;
    if (!scheduledReconciliation) {
      const internalSnapshot = buildOrderSnapshot({
        customer: context.customer,
        job: result.job,
        route: context.route,
        target: context.target,
        attempts,
        orderNumber,
        orderLookup: verified.lookup,
        proofReport: null,
        proofOrder: null,
        packageDetails: null,
        issues: [{
          source: "manual_order_association",
          severity: "warning",
          message: "Proof and shipment details will refresh from Lift on the next synchronized order snapshot."
        }]
      });
      orderSnapshotResponseCache.set(
        `${context.customer.lift_customer_id}:${context.job.job_id}`,
        internalSnapshot
      );
      const publicSnapshot = publicOrderStatusSnapshotFromInternal(
        internalSnapshot,
        context.workspace.status_access_policy.proof_visibility
      );
      await persistPublicOrderStatusSnapshot(publicSnapshot);
      statusLinksRebound = await rebindActiveOrderStatusTokensForJob({
        customer_id: context.customer.lift_customer_id,
        job_id: context.job.job_id,
        order_number: orderNumber,
        order_key: publicSnapshot.order_key
      });
    }

    res.json({
      job: result.job,
      association: result.association,
      reused: result.reused,
      verification: scheduledReconciliation?.verification ?? verified.verification,
      warnings: scheduledReconciliation ? [] : verified.warnings,
      status_links_rebound: statusLinksRebound,
      proof_refresh_required: true,
      association_mode: scheduledReconciliation
        ? "scheduled_uncertain_reconciliation"
        : "manual_verified",
      submit_attempt_preserved: Boolean(scheduledReconciliation),
      wrike_write_performed: false
    });
  } catch (error) {
    const status =
      error instanceof LiftOrderAssociationConflictError ||
      error instanceof ScheduledUncertainReconciliationError
        ? 409
        : 502;
    res.status(status).json({
      error: error instanceof Error ? error.message : "Lift order association failed."
    });
  }
});

app.get("/api/customers/:liftCustomerId/jobs/:jobId/order-lookup", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const job = await getJob(customer, req.params.jobId);

    if (!job) {
      res.status(404).json({
        error: "Preview job not found."
      });
      return;
    }

    const workspace = await getOrCreateWorkspace(customer);
    const route = workspace.output_routes.find((candidate) => candidate.output_route_id === job.output_route_id);
    const target = route ? ((await getTarget(route.target_id, false)) as TargetConfig | null) : null;
    const attempts = await listSubmitAttemptsForJob(customer, req.params.jobId);
    const orderNumber =
      job.target_order_number ??
      attempts.find((attempt) => attempt.response.lift_order_id)?.response.lift_order_id ??
      null;

    if (!route || !target) {
      res.status(409).json({
        error: "Job output route or target could not be found."
      });
      return;
    }

    if (!orderNumber) {
      res.status(409).json({
        error: "No Lift order number is available for this job yet."
      });
      return;
    }

    const lookup = await fetchLiftOrderLookup({
      target,
      route,
      orderNumber
    });

    res.status(lookup.ok ? 200 : 502).json({ lookup });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Lift order lookup failed."
    });
  }
});

app.get("/api/customers/:liftCustomerId/jobs/:jobId/proof-report", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const job = await getJob(customer, req.params.jobId);

    if (!job) {
      res.status(404).json({
        error: "Preview job not found."
      });
      return;
    }

    const workspace = await getOrCreateWorkspace(customer);
    const route = workspace.output_routes.find((candidate) => candidate.output_route_id === job.output_route_id);
    const target = route ? ((await getTarget(route.target_id, false)) as TargetConfig | null) : null;
    const attempts = await listSubmitAttemptsForJob(customer, req.params.jobId);
    const orderNumber =
      job.target_order_number ??
      attempts.find((attempt) => attempt.response.lift_order_id)?.response.lift_order_id ??
      null;
    const orderLineId = typeof req.query.order_line_id === "string" ? req.query.order_line_id : null;

    if (!route || !target) {
      res.status(409).json({
        error: "Job output route or target could not be found."
      });
      return;
    }

    if (!orderNumber) {
      res.status(409).json({
        error: "No Lift order number is available for this job yet."
      });
      return;
    }

    const proofReport = await fetchLiftProofReport({
      target,
      route,
      orderNumber,
      orderLineId
    });

    res.status(proofReport.ok ? 200 : 502).json({ proof_report: proofReport });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Lift proof report lookup failed."
    });
  }
});

app.get("/api/customers/:liftCustomerId/jobs/:jobId/package-details", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const job = await getJob(customer, req.params.jobId);

    if (!job) {
      res.status(404).json({
        error: "Preview job not found."
      });
      return;
    }

    const workspace = await getOrCreateWorkspace(customer);
    const route = workspace.output_routes.find((candidate) => candidate.output_route_id === job.output_route_id);
    const target = route ? ((await getTarget(route.target_id, false)) as TargetConfig | null) : null;
    const attempts = await listSubmitAttemptsForJob(customer, req.params.jobId);
    const orderNumber =
      job.target_order_number ??
      attempts.find((attempt) => attempt.response.lift_order_id)?.response.lift_order_id ??
      null;
    const orderLineId = typeof req.query.order_line_id === "string" ? req.query.order_line_id : null;

    if (!route || !target) {
      res.status(409).json({
        error: "Job output route or target could not be found."
      });
      return;
    }

    if (!orderNumber) {
      res.status(409).json({
        error: "No Lift order number is available for this job yet."
      });
      return;
    }

    const packageDetails = await fetchLiftPackageDetails({
      target,
      route,
      orderNumber,
      orderLineId
    });

    res.status(packageDetails.ok ? 200 : 502).json({ package_details: packageDetails });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Lift package details lookup failed."
    });
  }
});

app.get("/api/customers/:liftCustomerId/jobs/:jobId/order-snapshot", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const result = await loadBoundedInternalOrderSnapshot(customer, req.params.jobId);

    if ("error" in result) {
      res.status(result.errorStatus ?? 500).json({
        error: result.error
      });
      return;
    }

    res.json({ snapshot: result.snapshot, refresh: result.refresh });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Pathfinder order snapshot failed."
    });
  }
});

app.get("/api/order-status/lookup", async (req, res) => {
  try {
    const orderNumber = typeof req.query.order_number === "string" ? req.query.order_number : "";
    const match = await findPathfinderJobByOrderNumber(orderNumber);

    if (!match) {
      res.status(404).json({
        error: "No Pathfinder job matched that order number."
      });
      return;
    }

    const result = await buildInternalOrderSnapshotForJob(match.customer, match.job.job_id);

    if ("error" in result) {
      res.status(result.errorStatus ?? 500).json({
        error: result.error
      });
      return;
    }

    res.json({
      match: {
        customer_id: match.customer.lift_customer_id,
        customer_name: match.customer.customer_name,
        job_id: match.job.job_id,
        job_state: match.job.state,
        source_order_id: match.job.lift_payload.order.ext_id,
        target_order_number: result.context.orderNumber
      },
      snapshot: result.snapshot
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Internal order status lookup failed."
    });
  }
});

app.post("/api/customers/:liftCustomerId/jobs/:jobId/status-link", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const result = await createPublicStatusLinkForJob({
      customer,
      jobId: req.params.jobId,
      createdByEmail: typeof res.locals.authUser?.email === "string" ? res.locals.authUser.email : null
    });

    if ("error" in result) {
      res.status(result.errorStatus ?? 500).json({
        error: result.error
      });
      return;
    }

    res.status(201).json({
      status_url: result.status_url,
      token: result.token,
      expires_at: result.expires_at,
      snapshot: result.snapshot
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Could not create order status link."
    });
  }
});

async function postWrikeStatusLinkForJob(args: {
  customer: LiftCustomer;
  job_id: string;
  expected_task_id?: string | null;
  expected_order_number?: string;
  expected_connection_id?: string;
  prepared_by_email?: string | null;
}) {
  const job = await getJob(args.customer, args.job_id);
  if (!job) throw new Error("Preview job not found.");
  const evidence = job.source_evidence;
  if (
    !evidence ||
    evidence.provider !== "wrike" ||
    (args.expected_task_id && evidence.task_id !== args.expected_task_id)
    || (args.expected_connection_id && evidence.connection_id !== args.expected_connection_id)
  ) {
    throw new WrikeStatusWritebackConflictError(
      "This job is not bound to the expected Wrike Placard Order task."
    );
  }
  const orderNumber = valueAsString(job.target_order_number).trim().toUpperCase();
  if (args.expected_order_number && orderNumber !== args.expected_order_number) throw new WrikeStatusWritebackConflictError("The confirmed order changed before repair.");
  const contractNumber = valueAsString(job.canonical_order.order.contract_number)
    .trim()
    .toUpperCase();
  if (!orderNumber || !contractNumber) {
    throw new WrikeStatusWritebackConflictError(
      "The job needs a confirmed Lift order and contract number before writeback."
    );
  }
  const existing = (job.wrike_status_writebacks ?? []).find(
    (entry) => entry.task_id === evidence.task_id && entry.order_number === orderNumber
  );
  if (existing?.state === "posted") {
    return {
      posted: true as const,
      reused: true as const,
      writeback: existing,
      task_id: evidence.task_id,
      order_number: orderNumber,
      contract_number: contractNumber
    };
  }
  if (existing) {
    throw new WrikeStatusWritebackConflictError(
      `The Wrike status comment is already ${existing.state.replace(/_/g, " ")}; it will not be posted again.`
    );
  }

  const connection = await findCustomerSourceConnection(args.customer, evidence.connection_id);
  if (!connection || connection.provider !== "wrike") {
    throw new WrikeStatusWritebackConflictError(
      "The job's Wrike source connection is no longer available."
    );
  }
  const connectionSecrets = await readCustomerSourceConnectionSecrets(
    args.customer.lift_customer_id,
    connection.connection_id
  );
  const existingSecrets = connectionSecrets.wrike ?? {};
  const oauth = existingSecrets.oauth as WrikeOAuthCredentials | undefined;
  if (!oauth || oauth.scope !== "wsReadWrite") {
    throw new WrikeStatusWritebackConflictError(
      "Reconnect this Wrike connection with read/write authorization first."
    );
  }

  let writebackId: string | null = null;
  try {
    const statusLink = await createPublicStatusLinkForJob({
      customer: args.customer,
      jobId: job.job_id,
      createdByEmail: args.prepared_by_email ?? null
    });
    if ("error" in statusLink) {
      throw new WrikeStatusWritebackConflictError(statusLink.error);
    }
    const comment = [
      "Larger Than Life print order created successfully via Pathfinder.",
      `Lift order #${orderNumber}.`,
      `View live order status: ${statusLink.status_url}`,
      `Contract: ${contractNumber}`
    ].join("\n");
    const prepared = await prepareWrikeStatusWriteback(args.customer, {
      job_id: job.job_id,
      task_id: evidence.task_id,
      connection_id: evidence.connection_id,
      order_number: orderNumber,
      contract_number: contractNumber,
      comment_sha256: createHash("sha256").update(comment).digest("hex"),
      status_url_sha256: createHash("sha256").update(statusLink.status_url).digest("hex"),
      prepared_by_email: args.prepared_by_email ?? null
    });
    if (!prepared) throw new Error("Preview job not found.");
    writebackId = prepared.record.writeback_id;
    if (prepared.record.state !== "prepared") {
      throw new WrikeStatusWritebackConflictError(
        `The Wrike status comment is already ${prepared.record.state}; it will not be posted again.`
      );
    }
    const claimed = await transitionWrikeStatusWriteback(args.customer, {
      job_id: job.job_id,
      writeback_id: writebackId,
      expected_state: "prepared",
      next_state: "submission_uncertain"
    });
    if (!claimed) throw new Error("Preview job not found.");

    const posted = await postWrikeTaskComment(oauth, {
      task_id: evidence.task_id,
      text: comment
    });
    await writeCustomerSourceConnectionSecrets(
      args.customer.lift_customer_id,
      connection.connection_id,
      {
        provider: "wrike",
        wrike: { ...existingSecrets, oauth: posted.credentials }
      }
    );
    const finalized = await transitionWrikeStatusWriteback(args.customer, {
      job_id: job.job_id,
      writeback_id: writebackId,
      expected_state: "submission_uncertain",
      next_state: "posted",
      comment_id: posted.comment.comment_id
    });
    return {
      posted: true as const,
      reused: false as const,
      writeback: finalized?.record ?? prepared.record,
      task_id: evidence.task_id,
      order_number: orderNumber,
      contract_number: contractNumber
    };
  } catch (error) {
    if (error instanceof WrikeConnectionError && error.rotated_credentials) {
      await writeCustomerSourceConnectionSecrets(
        args.customer.lift_customer_id,
        connection.connection_id,
        {
          provider: "wrike",
          wrike: { ...existingSecrets, oauth: error.rotated_credentials }
        }
      ).catch(() => undefined);
    }
    throw error;
  }
}

app.post("/api/customers/:liftCustomerId/jobs/:jobId/wrike-status-writeback", async (req, res) => {
  if (!wrikeStatusWritebackEnabled) {
    res.status(423).json({ error: "Wrike status writeback is disabled at the API boundary." });
    return;
  }
  const expiresAt = Date.parse(wrikeStatusWritebackExpiresAt);
  if (!wrikeStatusWritebackTaskId || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    res.status(423).json({ error: "Wrike status writeback does not have an active bounded task window." });
    return;
  }

  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const job = await getJob(customer, req.params.jobId);
    if (!job) {
      res.status(404).json({ error: "Preview job not found." });
      return;
    }
    if (
      !job.source_evidence ||
      job.source_evidence.provider !== "wrike" ||
      job.source_evidence.task_id !== wrikeStatusWritebackTaskId
    ) {
      res.status(403).json({ error: "This job is not bound to the approved Wrike Placard Order task." });
      return;
    }
    const orderNumber = valueAsString(job.target_order_number).trim().toUpperCase();
    const contractNumber = valueAsString(job.canonical_order.order.contract_number).trim().toUpperCase();
    if (!orderNumber || !contractNumber) {
      res.status(409).json({ error: "The job needs a confirmed Lift order and contract number before writeback." });
      return;
    }
    const requiredConfirmation = `POST ${orderNumber} TO WRIKE`;
    if (valueAsString(req.body?.confirmation).trim().toUpperCase() !== requiredConfirmation) {
      res.status(400).json({ error: `Type ${requiredConfirmation} to post this comment.` });
      return;
    }
    const result = await postWrikeStatusLinkForJob({
      customer,
      job_id: job.job_id,
      expected_task_id: wrikeStatusWritebackTaskId,
      prepared_by_email:
        typeof res.locals.authUser?.email === "string" ? res.locals.authUser.email : null
    });
    res.status(result.reused ? 200 : 201).json(result);
  } catch (error) {
    res.status(error instanceof WrikeConnectionError || error instanceof WrikeStatusWritebackConflictError ? 409 : 500).json({
      error: error instanceof Error ? error.message : "Wrike status comment could not be posted.",
      retryable: false
    });
  }
});

app.post("/api/customers/:liftCustomerId/jobs/:jobId/certification", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const job = await getJob(customer, req.params.jobId);

    if (!job) {
      res.status(404).json({
        error: "Preview job not found."
      });
      return;
    }

    const refreshedJob = await refreshJobSubmitCertification(customer, job);
    res.json({
      job: refreshedJob,
      certification: refreshedJob.submit_certification,
      submit_request_masked: refreshedJob.submit_request_masked
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Submit certification refresh failed."
    });
  }
});

app.post("/api/customers/:liftCustomerId/jobs/:jobId/submit", async (req, res) => {
  try {
    const customer = await findLiftCustomer(req.params.liftCustomerId);
    const job = await getJob(customer, req.params.jobId);

    if (!job) {
      res.status(404).json({
        error: "Preview job not found."
      });
      return;
    }

    const reviewedFingerprint =
      typeof req.body?.reviewed_submit_fingerprint === "string"
        ? req.body.reviewed_submit_fingerprint.trim().toLowerCase()
        : "";

    const workspace = await getOrCreateWorkspace(customer);
    const outputRoute = workspace.output_routes.find((route) => route.output_route_id === job.output_route_id);

    if (!outputRoute) {
      const attempt = await persistSubmitAttempt(
        customer,
        createSubmitAttempt({
          job,
          idempotencyKey: `blocked:${job.job_id}:missing-route:${Date.now()}`,
          state: "Blocked",
          blockingItems: [],
          message: "Preview job output route could not be found."
        })
      );
      res.status(409).json({
        error: "Preview job output route could not be found.",
        attempt,
        certification: job.submit_certification
      });
      return;
    }

    const target = (await getTarget(outputRoute.target_id, false)) as TargetConfig | null;
    if (!target) {
      const attempt = await persistSubmitAttempt(
        customer,
        createSubmitAttempt({
          job,
          idempotencyKey: `blocked:${job.job_id}:missing-target:${Date.now()}`,
          state: "Blocked",
          blockingItems: [],
          message: "Preview job target could not be found."
        })
      );
      res.status(409).json({
        error: "Preview job target could not be found.",
        attempt,
        certification: job.submit_certification
      });
      return;
    }

    const submitProfile = submitProfileFromJob(outputRoute, job);
    const routeEnvironment = routeEnvironmentForTarget(target, outputRoute);
    const unmaskedSubmitRequest = buildLiftSubmitRequest(job.lift_payload, liftConfigForRoute(target, outputRoute));
    const submitRequestMasked = maskLiftSubmitRequest(unmaskedSubmitRequest);
    let submitIntegrity;
    try {
      submitIntegrity = assertReviewedSubmitIntegrity({
        job,
        reviewed_fingerprint: reviewedFingerprint,
        current_submit_request_masked: submitRequestMasked
      });
    } catch (error) {
      if (error instanceof SubmitIntegrityError) {
        res.status(409).json({ error: error.message, code: error.code });
        return;
      }
      throw error;
    }
    const idempotencyKey = buildSubmitIdempotencyKey(job, submitIntegrity.fingerprint);
    const existingAttempt = await getSubmitAttemptByIdempotencyKey(customer, idempotencyKey);
    if (
      existingAttempt &&
      existingAttempt.state !== "Blocked" &&
      existingAttempt.state !== "Gate Locked"
    ) {
      res.status(200).json({
        attempt: existingAttempt,
        reused: true,
        message:
          existingAttempt.state === "Submission Uncertain"
            ? "The exact submit attempt is uncertain and will not be sent again until reconciled."
            : "Existing submit attempt returned for the reviewed payload."
      });
      return;
    }
    const submitValidation = validateSubmitReadiness(unmaskedSubmitRequest, job.lift_payload, submitProfile, outputRoute);
    const certification = buildSubmitCertification({
      state: job.state,
      canonicalValidation: job.canonical_validation,
      liftValidation: job.lift_validation,
      submitValidation,
      unresolvedProducts: job.unresolved_products,
      request: unmaskedSubmitRequest,
      payload: job.lift_payload,
      profile: submitProfile,
      route: outputRoute,
      environment: routeEnvironment
    });

    const blockingItems = certification.items.filter((item) => item.blocking);
    const nonGateBlockers = blockingItems.filter((item) => item.item_id !== "external-submit-gate");
    if (nonGateBlockers.length) {
      const attempt = await persistSubmitAttempt(
        customer,
        createSubmitAttempt({
          job,
          idempotencyKey,
          state: "Blocked",
          blockingItems,
          certification,
          submitRequestMasked,
          message: "Preview job is not certified for Lift submit."
        })
      );
      res.status(409).json({
        error: "Preview job is not certified for Lift submit.",
        attempt,
        certification,
        blocking_items: nonGateBlockers,
        submit_request_masked: submitRequestMasked
      });
      return;
    }

    if (!externalLiftSubmitEnabled) {
      const attempt = await persistSubmitAttempt(
        customer,
        createSubmitAttempt({
          job,
          idempotencyKey,
          state: "Gate Locked",
          blockingItems,
          certification,
          submitRequestMasked,
          message: "External Lift submit is disabled by Pathfinder feature gate."
        })
      );
      res.status(423).json({
        error: "External Lift submit is disabled by Pathfinder feature gate.",
        attempt,
        certification,
        submit_request_masked: submitRequestMasked
      });
      return;
    }

    if (!certification.can_submit) {
      const attempt = await persistSubmitAttempt(
        customer,
        createSubmitAttempt({
          job,
          idempotencyKey,
          state: "Blocked",
          blockingItems,
          certification,
          submitRequestMasked,
          message: "Preview job is not certified for Lift submit."
        })
      );
      res.status(409).json({
        error: "Preview job is not certified for Lift submit.",
        attempt,
        certification,
        blocking_items: blockingItems,
        submit_request_masked: submitRequestMasked
      });
      return;
    }

    let documentPreflight: SubmitAttempt["document_preflight"];
    try {
      documentPreflight = await preflightSubmitDocuments({
        job,
        publication_enabled: wrikeLiftDocumentPublicationConfig.enabled,
        delivery_bucket_name: wrikeLiftDocumentPublicationConfig.bucket_name
      });
    } catch (error) {
      if (error instanceof SubmitIntegrityError) {
        res.status(409).json({ error: error.message, code: error.code, certification });
        return;
      }
      throw error;
    }

    const reservedAttempt = createSubmitAttempt({
      job,
      idempotencyKey,
      attemptId: submitAttemptId(job.customer_id, idempotencyKey),
      requestFingerprint: submitIntegrity.fingerprint,
      documentPreflight,
      state: "Submission Uncertain",
      blockingItems: [],
      certification,
      submitRequestMasked,
      message: "Submit intent reserved before the external Lift request."
    });
    const reservation = await reserveSubmitAttempt(customer, reservedAttempt);
    if (!reservation.created) {
      res.status(200).json({
        attempt: reservation.attempt,
        reused: true,
        message:
          reservation.attempt.state === "Submission Uncertain"
            ? "The exact submit attempt is uncertain and will not be sent again until reconciled."
            : "Existing submit attempt returned for the reviewed payload."
      });
      return;
    }

    const transportResult = await submitLiftOrder(unmaskedSubmitRequest, {
      mode: liftSubmitTransportMode,
      mockScenario: liftMockScenario
    });
    const attemptState: SubmitAttemptStatus = classifySubmitAttemptState(transportResult);
    const attempt = await finalizeReservedSubmitAttempt(
      customer,
      {
        ...reservation.attempt,
        state: attemptState,
        response: transportResult,
        updated_at: new Date().toISOString()
      }
    );
    let submittedJob = await getJob(customer, job.job_id);

    if (
      transportResult.error_translation?.category === "duplicate_order_name" &&
      job.lift_payload.order.order_title
    ) {
      const attempts = await listSubmitAttemptsForJob(customer, job.job_id);
      const duplicateNameAttemptCount = attempts.filter(
        (candidate) => candidate.response.error_translation?.category === "duplicate_order_name"
      ).length;
      const nextOrderName = appendOrderNameRetrySuffix(
        job.lift_payload.order.order_title,
        duplicateNameAttemptCount
      );
      submittedJob = await persistJobSnapshot(customer, {
        ...(submittedJob ?? job),
        state: "Ready",
        canonical_order: {
          ...(submittedJob ?? job).canonical_order,
          order: {
            ...(submittedJob ?? job).canonical_order.order,
            order_title: nextOrderName
          }
        },
        order_name_resolution_result: (submittedJob ?? job).order_name_resolution_result
          ? {
              ...(submittedJob ?? job).order_name_resolution_result!,
              value: nextOrderName
            }
          : undefined,
        lift_payload: {
          ...(submittedJob ?? job).lift_payload,
          order: {
            ...(submittedJob ?? job).lift_payload.order,
            order_title: nextOrderName
          }
        },
        submit_request_masked: {
          ...(submittedJob ?? job).submit_request_masked,
          body: {
            ...(submittedJob ?? job).submit_request_masked.body,
            order: {
              ...(submittedJob ?? job).submit_request_masked.body.order,
              order_title: nextOrderName
            }
          }
        }
      });
    }

    if (transportResult.status === "rejected" || transportResult.status === "error") {
      res.status(502).json({
        error:
          transportResult.error_translation?.category === "duplicate_order_name" && submittedJob?.lift_payload.order.order_title
            ? `${transportResult.message} Next retry prepared as ${submittedJob.lift_payload.order.order_title}.`
            : transportResult.message,
        attempt,
        job: submittedJob ?? job,
        certification,
        transport_mode: liftSubmitTransportMode,
        submit_request_masked: submitRequestMasked
      });
      return;
    }

    res.status(202).json({
      attempt,
      job: submittedJob ?? job,
      certification,
      transport_mode: liftSubmitTransportMode,
      submit_request_masked: submitRequestMasked
    });
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Lift submit failed."
    });
  }
});

app.get("/api/targets", async (_req, res) => {
  res.json({
    targets: await listTargets()
  });
});

async function targetProofingApiEnvironment(targetId: string, environmentId: string) {
  const target = (await listTargets()).find((candidate) => candidate.target_id === targetId);
  if (!target) {
    return { error: "Target was not found.", status: 404 } as const;
  }
  if (target.target_type !== "ERP" || target.adapter !== "lift-standard-graphics") {
    return { error: "Proofing API setup is available only for Lift ERP targets.", status: 409 } as const;
  }
  const environment = target.environments.find((candidate) => candidate.environment_id === environmentId);
  if (!environment) {
    return { error: "Target environment was not found.", status: 404 } as const;
  }
  return { target, environment } as const;
}

function targetAdminActorId(res: Response) {
  const uid = typeof res.locals.authUser?.uid === "string" ? res.locals.authUser.uid : "";
  return uid || (requireFirebaseAuth ? "unknown-authenticated-admin" : "local-development-admin");
}

app.get("/api/targets/:targetId/environments/:environmentId/proofing-api", async (req, res) => {
  try {
    const match = await targetProofingApiEnvironment(req.params.targetId, req.params.environmentId);
    if (!("target" in match)) {
      res.status(match.status).json({ error: match.error });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json(await readTargetEnvironmentProofingApi(req.params.targetId, req.params.environmentId));
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Proofing API configuration could not be loaded."
    });
  }
});

app.put("/api/targets/:targetId/environments/:environmentId/proofing-api", async (req, res) => {
  try {
    const match = await targetProofingApiEnvironment(req.params.targetId, req.params.environmentId);
    if (!("target" in match)) {
      res.status(match.status).json({ error: match.error });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json(
      await saveTargetEnvironmentProofingApi(
        req.params.targetId,
        req.params.environmentId,
        req.body ?? {},
        targetAdminActorId(res)
      )
    );
  } catch (error) {
    const status = error instanceof TargetProofingApiValidationError ? 400 : 500;
    res.status(status).json({
      error: error instanceof Error ? error.message : "Proofing API configuration could not be saved."
    });
  }
});

app.delete("/api/targets/:targetId/environments/:environmentId/proofing-api", async (req, res) => {
  try {
    const match = await targetProofingApiEnvironment(req.params.targetId, req.params.environmentId);
    if (!("target" in match)) {
      res.status(match.status).json({ error: match.error });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    res.json(
      await clearTargetEnvironmentProofingApi(
        req.params.targetId,
        req.params.environmentId,
        targetAdminActorId(res)
      )
    );
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Proofing API configuration could not be cleared."
    });
  }
});

app.put("/api/targets/:targetId", async (req, res) => {
  try {
    const target = await updateTarget(req.params.targetId, req.body as Partial<TargetConfig>);
    res.json(target);
  } catch (error) {
    res.status(500).json({
      error: error instanceof Error ? error.message : "Target save failed."
    });
  }
});

app.delete("/api/targets/:targetId", async (req, res) => {
  try {
    const targets = await deleteTarget(req.params.targetId);
    res.json({ targets });
  } catch (error) {
    const status = error instanceof TargetNotFoundError ? 404 : error instanceof TargetInUseError ? 409 : 500;
    res.status(status).json({
      error: error instanceof Error ? error.message : "Target delete failed."
    });
  }
});

app.get("/api/lift/product-catalog", async (req, res) => {
  const refreshRequested = req.query.refresh === "1" || req.query.refresh === "true";
  const requestedTargetId = req.query.target_id ? String(req.query.target_id) : "";
  const requestedEnvironmentId = req.query.environment_id ? String(req.query.environment_id) : "";
  const requestedCompanyId = req.query.company_id ? String(req.query.company_id) : "";
  const refreshStartedAt = Date.now();
  let refreshTelemetryEmitted = false;
  try {
    let targetId = requestedTargetId || undefined;
    const routeId = req.query.output_route_id ? String(req.query.output_route_id) : undefined;
    let environmentIdFilter = requestedEnvironmentId || undefined;
    let companyId = requestedCompanyId || undefined;
    const customerId = req.query.customer_id ? String(req.query.customer_id) : undefined;
    let refreshed = false;
    let refreshedCount = 0;
    let persistedCount = 0;
    let refreshOutcome: LiftProductCatalogRefreshOutcome | "not_requested" = "not_requested";
    let refreshCode: string | null = null;
    let refreshError: string | null = null;

    if (refreshRequested) {
      if (!targetId || !routeId || !customerId) {
        emitLiftProductCatalogRefreshTelemetry({
          target_id: requestedTargetId,
          environment_id: requestedEnvironmentId,
          company_id: requestedCompanyId,
          catalog_id: req.query.catalog_id,
          fetched_count: 0,
          persisted_count: 0,
          outcome: "scope_invalid",
          duration_ms: Date.now() - refreshStartedAt
        });
        refreshTelemetryEmitted = true;
        res.status(400).json({
          code: "lift_catalog_refresh_scope_required",
          error: "Select a customer, target, and output route before refreshing Lift products. No preview or Lift order was submitted."
        });
        return;
      }
      const workspace = await getWorkspace(customerId);
      const route =
        workspace?.output_routes.find((candidate) => candidate.output_route_id === routeId) ?? null;
      const target = (await getTarget(targetId, false)) as TargetConfig | null;

      if (!workspace || !route || !target || route.target_id !== target.target_id) {
        emitLiftProductCatalogRefreshTelemetry({
          target_id: targetId,
          environment_id: requestedEnvironmentId,
          company_id: requestedCompanyId,
          catalog_id: req.query.catalog_id,
          fetched_count: 0,
          persisted_count: 0,
          outcome: "scope_invalid",
          duration_ms: Date.now() - refreshStartedAt
        });
        refreshTelemetryEmitted = true;
        res.status(404).json({
          code: "lift_catalog_refresh_scope_not_found",
          error: "Pathfinder could not find that customer's selected Lift route. No setup, preview, or Lift order was changed."
        });
        return;
      }

      const environment =
        target.environments.find((candidate) => candidate.environment_id === route.environment_id) ??
        target.environments.find((candidate) => candidate.name === target.lift.active_environment);
      const environmentId = environment?.environment_id ?? route.environment_id ?? requestedEnvironmentId;
      const resolvedCompanyId =
        route.company_id ?? environment?.headers.Company ?? target.lift.headers.Company ?? requestedCompanyId;

      let fetchedCount = 0;
      try {
        const liftedProducts = await fetchLiftProductsFromTarget(target, route, req.query);
        fetchedCount = liftedProducts.length;
        const persistedProducts = await upsertLiftProductCatalog(liftedProducts);
        refreshed = true;
        refreshedCount = liftedProducts.length;
        persistedCount = persistedProducts.length;
        refreshOutcome = "success";
        emitLiftProductCatalogRefreshTelemetry({
          target_id: targetId,
          environment_id: environmentId,
          company_id: resolvedCompanyId,
          catalog_id: req.query.catalog_id,
          fetched_count: liftedProducts.length,
          persisted_count: persistedProducts.length,
          outcome: "success",
          duration_ms: Date.now() - refreshStartedAt
        });
        refreshTelemetryEmitted = true;
      } catch (error) {
        const collisionError =
          error instanceof LiftProductCatalogCollisionError ? error : null;
        const persistenceError =
          error instanceof LiftProductCatalogPersistenceError ? error : null;
        persistedCount =
          collisionError?.definitely_persisted_count ??
          persistenceError?.definitely_persisted_count ??
          0;
        refreshedCount = persistedCount;
        refreshOutcome =
          collisionError
            ? "catalog_identity_collision"
            : persistenceError?.persistence_outcome === "partial"
            ? "partially_persisted"
            : persistenceError?.persistence_outcome === "uncertain"
              ? "persistence_uncertain"
              : "temporarily_unavailable";
        refreshCode = collisionError
          ? "lift_catalog_cross_catalog_identity_collision"
          : null;
        if (collisionError) {
          refreshError = persistedCount > 0
            ? `Pathfinder saved ${persistedCount} non-conflicting products before a catalog identity conflict stopped the refresh. No existing product was overwritten. Reload and review the catalog scope before trying again. No preview or Lift order was submitted.`
            : "Pathfinder found Lift product identities already assigned to another catalog in this environment. Nothing was saved, and existing cached products were preserved. Review the catalog scope before trying again. No preview or Lift order was submitted.";
        } else if (persistenceError?.persistence_outcome === "partial") {
          refreshError = `Pathfinder saved ${persistedCount} of ${persistenceError.requested_count} products before the refresh stopped. Existing cached products were preserved. Reload before trying again. No preview or Lift order was submitted.`;
        } else if (persistenceError) {
          refreshError = `Pathfinder confirmed ${persistedCount} of ${persistenceError.requested_count} product saves, but could not verify the remaining products. Existing cached products were preserved. Reload and reconcile the catalog before trying again. No preview or Lift order was submitted.`;
        } else {
          refreshError = "Pathfinder could not refresh this Lift product catalog right now. Existing cached products were preserved. No preview or Lift order was submitted.";
        }
        emitLiftProductCatalogRefreshTelemetry({
          target_id: targetId,
          environment_id: environmentId,
          company_id: resolvedCompanyId,
          catalog_id: req.query.catalog_id,
          fetched_count: fetchedCount,
          persisted_count: persistedCount,
          collision_count: collisionError?.collision_count ?? 0,
          outcome: refreshOutcome,
          duration_ms: Date.now() - refreshStartedAt
        });
        refreshTelemetryEmitted = true;
      }
    }

    if (customerId && routeId) {
      const workspace = await getWorkspace(customerId);
      const selectedRoute = workspace?.output_routes.find(
        (candidate) => candidate.output_route_id === routeId
      );
      if (selectedRoute) {
        targetId = selectedRoute.target_id;
        environmentIdFilter = selectedRoute.environment_id;
        companyId = selectedRoute.company_id ?? undefined;
      }
    }

    const products = await listLiftUnitCatalog({
      target_id: targetId,
      environment_id: environmentIdFilter,
      company_id: companyId,
      q: req.query.q ? String(req.query.q) : undefined,
      product_id: req.query.product_id ? String(req.query.product_id) : undefined,
      product_name: req.query.product_name ? String(req.query.product_name) : undefined,
      catalog_id: req.query.catalog_id ? String(req.query.catalog_id) : undefined,
      catalog_name: req.query.catalog_name ? String(req.query.catalog_name) : undefined,
      product_type: req.query.product_type ? String(req.query.product_type) : undefined,
      accounting_item_code: req.query.accounting_item_code ? String(req.query.accounting_item_code) : undefined,
      parent_product_id: req.query.parent_product_id ? String(req.query.parent_product_id) : undefined,
      status: req.query.status ? String(req.query.status) : undefined,
      include_inactive: req.query.include_inactive === "1" || req.query.include_inactive === "true",
      fetch_size: req.query.fetchSize
        ? Number(req.query.fetchSize)
        : req.query.fetch_size
          ? Number(req.query.fetch_size)
          : undefined,
      fetch_offset: req.query.fetchOffset
        ? Number(req.query.fetchOffset)
        : req.query.fetch_offset
          ? Number(req.query.fetch_offset)
          : undefined
    });

    res.json({
      products,
      refreshed,
      refreshed_count: refreshedCount,
      persisted_count: persistedCount,
      refresh_outcome: refreshOutcome,
      refresh_code: refreshCode,
      refresh_error: refreshError,
      source: refreshed ? "lift-api" : persistedCount > 0 ? "local-cache-partial" : "local-cache"
    });
  } catch {
    if (refreshRequested && !refreshTelemetryEmitted) {
      emitLiftProductCatalogRefreshTelemetry({
        target_id: requestedTargetId,
        environment_id: requestedEnvironmentId,
        company_id: requestedCompanyId,
        catalog_id: req.query.catalog_id,
        fetched_count: 0,
        persisted_count: 0,
        outcome: "temporarily_unavailable",
        duration_ms: Date.now() - refreshStartedAt
      });
    }
    res.status(503).json({
      code: "lift_catalog_temporarily_unavailable",
      error: refreshRequested
        ? "Pathfinder could not complete this product catalog refresh right now. Existing cached products were preserved. No preview or Lift order was submitted."
        : "Pathfinder could not load cached Lift products right now. Try again shortly."
    });
  }
});

app.post("/api/lift/preview", (req, res) => {
  const canonicalOrder = req.body?.canonicalOrder ?? sampleCanonicalOrder;
  const canonicalValidation = validateCanonicalOrder(canonicalOrder);
  const liftPayload = generateLiftPayload(canonicalOrder);
  const liftValidation = validateLiftPayload(liftPayload);
  const submitRequest = maskLiftSubmitRequest(buildLiftSubmitRequest(liftPayload));

  res.json({
    canonicalValidation,
    liftValidation,
    liftPayload,
    submitRequest
  });
});

if (!process.env.AWS_LAMBDA_FUNCTION_NAME && process.env.PATHFINDER_RUNTIME !== "lambda") {
  app.listen(port, () => {
    console.log(`Pathfinder API listening on http://127.0.0.1:${port}`);
  });
}

export async function runConfiguredIntakeStatusRepairs() {
  return runIntakeStatusRepairs(async target => {
    const config = getIntakeStatusRepairConfig(process.env);
    if (!config.sweep.enabled) throw new Error("Intake status repair is disabled");
    const context = await readWrikeIntakeFeedbackScope(config.sweep.scope);
    if (context.customer_id !== target.customer_id || context.connection.connection_id !== target.connection_id || context.connection.provider !== "wrike" || context.connection.status !== "Active" ||
      context.method.source !== "Wrike" || context.method.status !== "Active" || context.method.source_config.wrike?.connection_id !== target.connection_id) throw new Error("Intake repair scope changed");
    return postWrikeStatusLinkForJob({ customer: context.customer, job_id: target.job_id, expected_task_id: target.task_id,
      expected_order_number: target.order_number, expected_connection_id: target.connection_id, prepared_by_email: null });
  });
}
