/** Core conduit exports: connector definitions, app factory, auth, cron, observability, audit, and LLM integration. */

export type {
  ConnectorDefinition,
  ConnectorManifest,
  ConnectorContext,
  ConnectorMethodContext,
  ConnectorRuntime,
  ConnectorConfigField,
  ConnectorEventDefinition,
  ConnectorMethodManifest,
  ConnectorMethodDefinition,
  ConnectorHttpMethodDefinition,
  RegisteredConnector,
} from './connector.js'
export { defineConnector, toConnectorManifest } from './connector.js'
export { createConduit } from './app.js'
export type { Conduit, ConduitOptions, ConduitHandler, ConduitHandlerContext, ConduitServer, ProcessConfig, WebhookOptions, ConnectorHandle } from './app.js'
export type {
  ConduitAuditCoverage,
  ConduitAuditOrigin,
  ConduitAuditProtection,
  ConduitAuditReport,
  ConduitAuditRoute,
  ConduitAuditSummary,
  ConduitAuditSurface,
} from './audit.js'
export type { CronJobInfo } from './cron.js'
export { createConduitDb } from './db.js'
export type { ConduitDb, AuthConfig, AuthConfigInput } from './db.js'
export { createConnectorObservabilityRecorder, createMemoryConnectorObservabilityStore, CONNECTOR_OBSERVABILITY_BASE_BUCKET_MS } from './connector-observability.js'
export type {
  ConnectorRuntimeStatus,
  ConnectorEvent,
  ConnectorStatusRecord,
  ConnectorObservabilityError,
  ConnectorObservabilityBucket,
  ConnectorObservabilitySummary,
  ConnectorObservabilityQuery,
  ConnectorObservabilityReport,
} from './connector-observability.js'
export type { EffectRecord } from '@yellatech/engine'
export { createAuthClient } from './auth.js'
export type { AuthClient } from './auth.js'
export { executeHttpMethod, renderTemplateValue } from './http-method.js'
export { createRequestClient, joinUrl, prepareAuthenticatedRequest } from './outbound-auth.js'
export type {
  OutboundAuth,
  OutboundAuthToken,
  OutboundAuthTokenStore,
  PreparedRequest,
  RequestClient,
  CreateRequestClientOptions,
  NoOutboundAuth,
  ApiKeyOutboundAuth,
  BasicOutboundAuth,
  OAuth2OutboundAuth,
  JwtBearerOutboundAuth,
  CustomOutboundAuth,
} from './outbound-auth.js'
export { createConnectorEvent, wrapPayload } from './normalize.js'
export type { LLMMessage, LLMRequest, LLMResponse, LLMToolDefinition, LLMToolCall, EmitDefinition, EmitOption, DecideOptions, DecideResult, DescribeContextResult } from '../llm/types.js'
export { normalizeEmit, emitToString } from '../llm/types.js'
export { loadSkills } from '../llm/skills.js'
export { assembleContext, emitsToTools } from '../llm/context.js'
