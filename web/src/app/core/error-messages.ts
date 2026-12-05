import { ApiFailure, PortalErrorCode } from './api-error';

/** Written as values because a brace in the text of a message cannot be translated. */
const TEMPLATE_CREDENTIAL = '{credential}';
const TEMPLATE_SCHEME = '{scheme}';

const MESSAGES: Record<PortalErrorCode, () => string> = {
  unauthenticated: () => $localize`:@@error.unauthenticated:Session expired. Sign in again.`,
  access_denied: () =>
    $localize`:@@error.access_denied:You are not allowed to perform this operation.`,
  tool_disabled: () =>
    $localize`:@@error.tool_disabled:The tool has been switched off by an administrator.`,
  confirmation_required: () =>
    $localize`:@@error.confirmation_required:This operation requires confirmation.`,
  confirmation_failed: () =>
    $localize`:@@error.confirmation_failed:Confirmation failed or expired.`,
  confirmation_superseded: () =>
    $localize`:@@error.confirmation_superseded:The operation was replaced by a newer one.`,
  confirmation_cancelled: () =>
    $localize`:@@error.confirmation_cancelled:The operation was cancelled.`,
  confirmation_blocked: () =>
    $localize`:@@error.confirmation_blocked:Another irreversible operation is waiting for a code.`,
  already_registered: () =>
    $localize`:@@error.already_registered:Authenticator is already registered. Remove it to register again.`,
  invalid_code: () => $localize`:@@error.invalid_code:Invalid code.`,
  enrollment_invalid: () =>
    $localize`:@@error.enrollment_invalid:Registration expired or 3 wrong codes were entered.`,
  credential_required: () =>
    $localize`:@@error.credential_required:Connect your account in this system first.`,
  not_found_or_denied: () =>
    $localize`:@@error.not_found_or_denied:Resource not found or you do not have access to it.`,
  invalid_argument: () => $localize`:@@error.invalid_argument:Invalid input.`,
  rate_limited: () => $localize`:@@error.rate_limited:Too many requests. Try again in a moment.`,
  step_up_required: () =>
    $localize`:@@error.step_up_required:This operation requires re-authentication (MFA).`,
  upstream_unavailable: () =>
    $localize`:@@error.upstream_unavailable:The service is temporarily unavailable.`,
  internal_error: () =>
    $localize`:@@error.internal_error:An unexpected error occurred. Try again later.`,
  invalid_request: () => $localize`:@@error.invalid_request:The request was rejected as invalid.`,
  csrf_invalid: () =>
    $localize`:@@error.csrf_invalid:The form has expired. Refresh the page and try again.`,
  secret_invalid: () => $localize`:@@error.secret_invalid:Token is invalid or expired.`,
  hash_mismatch: () =>
    $localize`:@@error.hash_mismatch:The definition changed in the meantime. Refresh the view.`,
  not_requestable: () =>
    $localize`:@@error.not_requestable:The entitlement system does not accept requests from the portal. Submit the request directly in the entitlement system.`,
  manifest_rejected: () =>
    $localize`:@@error.manifest_rejected:The definition was rejected and cannot be approved.`,
  server_rejected: () =>
    $localize`:@@error.server_rejected:The gateway did not accept the server settings.`,
  scope_mapping_rejected: () =>
    $localize`:@@error.scope_mapping_rejected:The gateway did not accept the scope mapping. Nothing was saved.`,
  override_rejected: () =>
    $localize`:@@error.override_rejected:The gateway did not accept the override.`,
  system_rejected: () =>
    $localize`:@@error.system_rejected:The credential broker did not accept the system settings.`,
  service_account_key_rejected: () =>
    $localize`:@@error.service_account_key_rejected:The credential broker did not accept the service account key. Nothing was saved.`,
  server_exists: () =>
    $localize`:@@error.server_exists:A server with this identifier already exists.`,
  connection_discovery_empty: () =>
    $localize`:@@error.connection_discovery_empty:The service did not return any site for your account. Check that your account has access to a site of this system and connect again.`,
  connection_changed: () =>
    $localize`:@@error.connection_changed:The certificate presented by the server changed since you opened the card. Check the new one and approve again.`,
  no_pending_connection: () =>
    $localize`:@@error.no_pending_connection:No connection of this server is waiting for approval. Refresh the view.`,
  refresh_too_frequent: () =>
    $localize`:@@error.refresh_too_frequent:The server was checked a moment ago. Wait a few seconds and try again.`,
  precondition_failed: () =>
    $localize`:@@error.precondition_failed:Someone changed this in the meantime. Reload the data and make your change again.`,
  precondition_required: () =>
    $localize`:@@error.precondition_required:The data has to be loaded before it can be changed. Reload the page.`,
  admin_mfa_max_age_out_of_range: () =>
    $localize`:@@error.admin_mfa_max_age_out_of_range:The fresh MFA window is outside the range the gateway accepts now.`,
  confirmation_floor_below_minimum: () =>
    $localize`:@@error.confirmation_floor_below_minimum:The lowest level is below the minimum the gateway accepts now.`,
  confirmation_default_below_floor: () =>
    $localize`:@@error.confirmation_default_below_floor:The default level cannot be lower than the lowest level.`,
  confirmation_user_choice_not_allowed: () =>
    $localize`:@@error.confirmation_user_choice_not_allowed:The operator of this installation does not allow users to choose their level.`,
  auto_accept_not_allowed: () =>
    $localize`:@@error.auto_accept_not_allowed:The operator of this installation does not allow accepting description changes automatically.`,
  always_confirm_not_applicable: () =>
    $localize`:@@error.always_confirm_not_applicable:A tool that only reads has no code to require.`,
  tool_not_approved: () =>
    $localize`:@@error.tool_not_approved:Approve the tool first. Only an approved tool can be marked.`,
  confirmation_level_fixed: () =>
    $localize`:@@error.confirmation_level_fixed:This installation does not let users choose their level.`,
  confirmation_level_below_floor: () =>
    $localize`:@@error.confirmation_level_below_floor:That level is below the lowest one this installation allows.`,
  flow_invalid: () =>
    $localize`:@@error.flow_invalid:The connection link expired or was already used. Start again.`,
  provider_error: () =>
    $localize`:@@error.provider_error:The system did not respond correctly. Try again in a moment.`,
  cancelled: () => $localize`:@@error.cancelled:Connection cancelled.`,
};

export function errorMessage(code: PortalErrorCode): string {
  return MESSAGES[code]();
}

function manifestRejectedMessage(reason: string | undefined): string {
  switch (reason) {
    case 'risk_lowered':
      return $localize`:@@error.risk_lowered:The new definition lowers the tool's risk level, so it will not be approved. Fix the risk in the manifest and redeploy the server.`;
    case 'environment_mismatch':
      return $localize`:@@error.environment_mismatch:The manifest is meant for a different environment and was rejected.`;
    case 'credential_type_mismatch':
      return $localize`:@@error.credential_type_mismatch:The manifest does not match the credential type configured for the system and was rejected.`;
    case 'classification_inconsistent':
      return $localize`:@@error.classification_inconsistent:Risk and action do not match. Read pairs with the read action, write with update or admin, delete with delete or admin.`;
    case 'classification_required':
      return $localize`:@@error.classification_required:This tool comes from an adapter and needs classification: choose a risk and an action.`;
    case 'classification_not_allowed':
      return $localize`:@@error.classification_not_allowed:The gateway does not accept this classification. The adapter is read-only: its tool can only be approved as Read (read), and definitions from other sources are not classified.`;
    case 'adapter_mode_mismatch':
      return $localize`:@@error.adapter_mode_mismatch:The server mode in the gateway does not match the manifest source. Check the adapter configuration.`;
    default:
      return errorMessage('manifest_rejected');
  }
}

function manifestInvalidMessage(manifestReason: string | undefined): string {
  switch (manifestReason) {
    case 'environment_mismatch':
      return $localize`:@@error.manifest_invalid_environment:The manifest of the server is meant for a different environment and was rejected.`;
    case 'credential_type_mismatch':
      return $localize`:@@error.manifest_invalid_credential:The manifest does not match the credential type of the system and was rejected.`;
    case 'policies_invalid':
      return $localize`:@@error.manifest_invalid_policies:The policies in the manifest of the server are not valid.`;
    case 'resource_types_invalid':
      return $localize`:@@error.manifest_invalid_types:The resource type declarations in the manifest of the server are not valid.`;
    case 'adapter_source_mismatch':
      return $localize`:@@error.manifest_invalid_adapter:The manifest source differs from the one the server was added with.`;
    case 'foreign_manifest_mismatch':
      return $localize`:@@error.manifest_invalid_foreign:The manifest the connector received does not match this foreign server (another system or kind of source).`;
    case 'adapter_requires_foreign_registration':
      return $localize`:@@error.manifest_invalid_adapter_foreign:This address is an adapter in front of a foreign MCP server. Add it as a foreign server.`;
    case 'prompts_invalid':
    case 'resources_invalid':
    case 'resource_templates_invalid':
      return $localize`:@@error.manifest_invalid_primitives:The prompts, resources or resource templates in the manifest are not valid.`;
    default:
      return $localize`:@@error.manifest_invalid:The manifest of the server failed the checks of the gateway.`;
  }
}

function serverRejectedMessage(
  reason: string | undefined,
  manifestReason?: string,
  connectorReason?: string,
): string {
  switch (reason) {
    case 'address_refused':
      return $localize`:@@error.address_refused:The gateway does not connect to this address: it resolves to a loopback, link-local, unspecified or multicast address.`;
    case 'plain_http_not_allowed':
      return $localize`:@@error.plain_http_not_allowed:An http address needs the "Allow plain HTTP" option.`;
    case 'tls_handshake_failed':
      return $localize`:@@error.tls_handshake_failed:The gateway could not complete a TLS handshake with this address. Check the host, the port and that the server speaks HTTPS.`;
    case 'manifest_unreachable':
      return $localize`:@@error.manifest_unreachable:The gateway reached the server but could not read its manifest at /.well-known/mcp-manifest. Check that the server runs the current starter and trusts the gateway keys.`;
    case 'manifest_invalid':
      return manifestInvalidMessage(manifestReason);
    case 'namespace_conflict':
      return $localize`:@@error.namespace_conflict:Another server already owns the policy namespace of this server.`;
    case 'tls_mode_not_allowed':
      return $localize`:@@error.tls_mode_not_allowed:The certificate does not allow this trust mode. Choose pinned, or fix the certificate for the host.`;
    case 'system_mismatch':
      return $localize`:@@error.system_mismatch:The server claims another system than the one you entered, so it was not added. Check the address, or clear the System field.`;
    case 'system_reserved':
      return $localize`:@@error.system_reserved:This system identifier is reserved for a component of the platform.`;
    case 'credential_types_mixed':
      return $localize`:@@error.credential_types_mixed:A service account cannot be combined with a user credential type.`;
    case 'credential_type_not_accepted':
      return $localize`:@@error.credential_type_not_accepted:The credential type in use has to be one of the accepted types.`;
    case 'internal_url_path_invalid':
      return $localize`:@@error.internal_url_path_invalid:The gateway cannot use the path in this address.`;
    case 'connector_not_configured':
      return $localize`:@@error.connector_not_configured:No connector is configured in the gateway, so it cannot serve a foreign server. Ask the platform administrators to set the connector address.`;
    case 'config_rejected':
      return configRejectedMessage(connectorReason);
    case 'foreign_unreachable':
      return $localize`:@@error.foreign_unreachable:The connector could not connect to the foreign server at this address. Nothing was added. Check the host, the port and the firewall between them.`;
    case 'foreign_tls_handshake_failed':
      return $localize`:@@error.foreign_tls_handshake_failed:The connector could not complete a TLS handshake with the foreign server. Nothing was added. Check that the server speaks HTTPS on this port and that a CA the connector trusts issued its certificate.`;
    case 'foreign_address_refused':
      return $localize`:@@error.foreign_address_refused:The connector refuses to connect to this address (loopback, link-local or another forbidden range). Nothing was added.`;
    case 'foreign_catalog_pending':
      return $localize`:@@error.foreign_catalog_pending:The connector is still reading the tools of the foreign server. Open the server in a moment and refresh it.`;
    case 'connector_policy_mismatch':
      return $localize`:@@error.connector_policy_mismatch:The connector and gateway configuration do not match. Report it to the platform administrators.`;
    case 'foreign_server_managed':
      return $localize`:@@error.foreign_server_managed:This is a foreign server. Change it on its own screen, not in the server list.`;
    case 'discovery_secret_missing':
    case 'discovery_secret_invalid':
    case 'discovery_secret_unbound':
      return $localize`:@@error.discovery_secret:The secret for listing the foreign server's tools is missing, invalid or not bound to this server.`;
    case 'variable_pattern_refused':
      return $localize`:@@error.variable_pattern_refused:A resource variable pattern could match a path that leaves the allowed area (for example "..") and was refused.`;
    case 'credential_mode_not_configured':
      return $localize`:@@error.credential_mode_not_configured:The credential broker has no such authentication mode for this system. Choose another one, or ask the platform administrators to configure the system first.`;
    case 'header_name_not_allowed':
      return $localize`:@@error.header_name_not_allowed:This header name is not allowed. Use Authorization, Api-Key, Private-Token or a name that starts with X- and is not reserved.`;
    case 'header_template_invalid':
      return $localize`:@@error.header_template_invalid:The header value template is not valid. It needs exactly one ${TEMPLATE_CREDENTIAL}:credential: and at most one ${TEMPLATE_SCHEME}:scheme:, printable ASCII only, up to 256 characters.`;
    case 'header_required':
      return $localize`:@@error.header_required:This authentication mode needs the name of the header and a value template.`;
    case 'header_not_applicable':
      return $localize`:@@error.header_not_applicable:Without authentication there is no header to send. Remove the header settings.`;
    case 'none_not_acknowledged':
      return $localize`:@@error.none_not_acknowledged:Confirm that you know the server runs without authentication.`;
    case 'adopt_not_applicable':
      return $localize`:@@error.adopt_not_applicable:Only an existing adapter server can be taken over as a foreign server.`;
    default:
      return errorMessage('server_rejected');
  }
}

/** Why the connector refused the settings (`connectorReason`); a value this portal does not know gets the general sentence. */
function configRejectedMessage(connectorReason: string | undefined): string {
  switch (connectorReason) {
    case 'limits_over_budget':
      return $localize`:@@error.config_limits_over_budget:The connector refused the limits: concurrent calls times response size is more than it can hold in memory. Lower one of them. Nothing was added.`;
    case 'schema_invalid':
      return $localize`:@@error.config_schema_invalid:The connector refused the settings as not valid. Nothing was added.`;
    case 'variable_pattern_refused':
    case 'template_authority_variable':
      return $localize`:@@error.config_pattern:The connector refused a resource pattern that could leave the allowed area or change the host of the address. Nothing was added.`;
    case 'system_mismatch':
    case 'server_id_mismatch':
      return $localize`:@@error.config_identity:The connector expected a different system or server identifier. Nothing was added.`;
    case 'revision_mismatch':
      return $localize`:@@error.config_revision:The connector and the gateway have different revisions of the settings. Try again.`;
    default:
      return $localize`:@@error.config_rejected:The connector refused the settings of the foreign server. Nothing was added.`;
  }
}

function scopeMappingRejectedMessage(reason: string | undefined): string {
  switch (reason) {
    case 'unknown_resource_type':
      return $localize`:@@error.unknown_resource_type:No registered server declares the resource type of one of the scopes. Nothing was saved.`;
    case 'scope_not_grantable':
      return $localize`:@@error.scope_not_grantable:The server declares no scope pattern for the type of one of the scopes, so it cannot be granted. Nothing was saved.`;
    case 'scope_invalid':
      return $localize`:@@error.scope_invalid:The part after the slash does not match the scope pattern of its type. Nothing was saved.`;
    case 'group_duplicate':
      return $localize`:@@error.group_duplicate:A group appears twice. Nothing was saved.`;
    default:
      return errorMessage('scope_mapping_rejected');
  }
}

function overrideRejectedMessage(reason: string | undefined): string {
  switch (reason) {
    case 'not_forbid':
      return $localize`:@@error.not_forbid:An override can only forbid. Use a forbid policy.`;
    case 'not_one_policy':
      return $localize`:@@error.not_one_policy:The text has to hold exactly one policy.`;
    case 'id_invalid':
      return $localize`:@@error.id_invalid:The identifier has to look like override- followed by a name.`;
    case 'target_mismatch':
      return $localize`:@@error.target_mismatch:The policy does not fit the target: for the gateway it has to decide the call action on a tool, for a server it must not mention the tool or the call action.`;
    case 'invalid_policy':
      return $localize`:@@error.invalid_policy:The policy does not parse or does not validate against the schema of its target.`;
    case 'id_mismatch':
      return $localize`:@@error.id_mismatch:The @id annotation in the text has to equal the identifier of the override.`;
    case 'target_unknown':
      return $localize`:@@error.target_unknown:There is no server with this identifier in the registry.`;
    default:
      return errorMessage('override_rejected');
  }
}

function systemRejectedMessage(reason: string | undefined): string {
  switch (reason) {
    case 'client_secret_required':
      return $localize`:@@error.client_secret_required:The client secret has to be entered again when the base address, the authorization or token address or the client identifier changes.`;
    case 'token_url_not_settable':
      return $localize`:@@error.token_url_not_settable:A token exchange system takes no token address: the broker uses the one of its identity provider.`;
    case 'credential_type_not_supported_by_adapter':
      return $localize`:@@error.credential_type_not_supported_by_adapter:A generic REST system takes user secrets or a service account, not both, and no OAuth.`;
    case 'audience_not_allowed':
      return $localize`:@@error.audience_not_allowed:This audience is not on the list of audiences that the operator allowed in the broker configuration.`;
    case 'product_required':
      return $localize`:@@error.product_required:This adapter needs the product (Jira or Confluence).`;
    case 'exchange_audience_required':
      return $localize`:@@error.exchange_audience_required:A token exchange system needs the audience of the token.`;
    case 'system_reserved':
      return $localize`:@@error.system_reserved_system:This system identifier is reserved for a component of the platform.`;
    case 'default_type_not_supported':
      return $localize`:@@error.default_type_not_supported:The default credential type has to be one of the supported types.`;
    case 'credential_types_mixed':
      return $localize`:@@error.credential_types_mixed_system:A service account cannot be combined with a user credential type.`;
    case 'oauth_required':
      return $localize`:@@error.oauth_required:OAuth needs the client settings: identifier, secret and the authorization and token addresses.`;
    default:
      return errorMessage('system_rejected');
  }
}

function serviceAccountKeyRejectedMessage(reason: string | undefined): string {
  switch (reason) {
    case 'system_not_service_account':
      return $localize`:@@error.system_not_service_account:This system does not take a service account. Add the credential type service account to it first.`;
    case 'basic_scheme_required':
      return $localize`:@@error.basic_scheme_required:A login and password can only be saved for a system in the Basic scheme. Enter the key as a single value instead.`;
    case 'value_not_basic_credential':
      return $localize`:@@error.value_not_basic_credential:A value for a system in the Basic scheme has to be the base64 of login:password. Enter the login and the password instead.`;
    case 'expires_at_in_past':
      return $localize`:@@error.expires_at_in_past:The expiry has to be in the future.`;
    default:
      return errorMessage('service_account_key_rejected');
  }
}

export function failureMessage(failure: ApiFailure): string {
  if (failure.code === 'service_account_key_rejected') {
    return serviceAccountKeyRejectedMessage(failure.reason);
  }
  if (failure.code === 'server_rejected') {
    return serverRejectedMessage(failure.reason, failure.manifestReason, failure.connectorReason);
  }
  if (failure.code === 'scope_mapping_rejected') {
    return scopeMappingRejectedMessage(failure.reason);
  }
  if (failure.code === 'override_rejected') {
    return overrideRejectedMessage(failure.reason);
  }
  if (failure.code === 'system_rejected') {
    return systemRejectedMessage(failure.reason);
  }
  if (failure.code === 'manifest_rejected') {
    return manifestRejectedMessage(failure.reason);
  }
  if (failure.code === 'invalid_request' && failure.reason === 'invalid_filter') {
    return $localize`:@@error.invalid_filter:This filter cannot be saved in the address. Change the selection.`;
  }
  if (failure.code === 'rate_limited' && failure.retryAfterSeconds) {
    return $localize`:@@error.rate_limited_retry:Too many requests. Try again in ${failure.retryAfterSeconds}:seconds: s.`;
  }
  return errorMessage(failure.code);
}
