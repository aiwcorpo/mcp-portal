package pl.aiwcorpo.mcp.portal.bff;

import static com.github.tomakehurst.wiremock.client.WireMock.aResponse;
import static com.github.tomakehurst.wiremock.client.WireMock.anyRequestedFor;
import static com.github.tomakehurst.wiremock.client.WireMock.request;
import static com.github.tomakehurst.wiremock.client.WireMock.urlPathEqualTo;
import static org.assertj.core.api.Assertions.assertThat;

import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;

import com.github.tomakehurst.wiremock.client.ResponseDefinitionBuilder;
import com.github.tomakehurst.wiremock.verification.LoggedRequest;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import pl.aiwcorpo.mcp.portal.bff.support.TestBrowser;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * The security settings of the installation, the marks of tools that always need a code and the confirmation level of a
 * user (C12 over C5): the group, the preconditions, what is passed on from the gateway, and the refusals the contract names.
 */
class SecuritySettingsTest extends PortalHarness {

    private static final String ETAG = "\"Zx8Tq2LmWk93vNpA\"";
    private static final Map<String, String> SAME_ORIGIN = Map.of("Sec-Fetch-Site", "same-origin");
    private static final String SETTINGS = "/api/v1/admin/settings/security";
    private static final String MARKS = "/api/v1/admin/always-confirm";
    private static final String MARK = "/api/v1/admin/registry/servers/{serverId}/tools/{tool}/always-confirm";
    private static final String MARK_PATH = "/api/v1/admin/registry/servers/mcp-jira/tools/update_issue/always-confirm";
    private static final String GATEWAY_MARK = "/admin/v1/registry/servers/mcp-jira/tools/update_issue/always-confirm";
    private static final String LEVEL = "/api/v1/me/confirmation-level";
    private static final String GATEWAY_LEVEL = "/admin/v1/me/confirmation-level";
    private static final String GATEWAY_SETTINGS = "/admin/v1/settings/security";

    @AfterEach
    void defaultStubs() {
        GATEWAY.resetToDefaultMappings();
        GATEWAY.resetRequests();
    }

    private TestBrowser admin() {
        TestBrowser browser = login(CAROL, Instant.now());
        browser.get("/api/v1/me");
        return browser;
    }

    private TestBrowser adminWithStaleLogin() {
        TestBrowser browser = login(CAROL, Instant.now().minus(Duration.ofHours(2)));
        browser.get("/api/v1/me");
        return browser;
    }

    private static void stub(String method, String path, int status, String body, String... headers) {
        ResponseDefinitionBuilder answer = aResponse().withStatus(status).withHeader("Content-Type", "application/json")
                .withBody(body);
        for (int i = 0; i < headers.length; i += 2) {
            answer.withHeader(headers[i], headers[i + 1]);
        }
        GATEWAY.stubFor(request(method, urlPathEqualTo(path)).atPriority(1).willReturn(answer));
    }

    private static List<LoggedRequest> sent(String path) {
        return GATEWAY.findAll(anyRequestedFor(urlPathEqualTo(path)));
    }

    private static String etagOf(HttpResponse<String> response) {
        return response.headers().firstValue("ETag").orElse("").replace("--gzip", "");
    }

    private static String settingsBody() {
        return C12.requestExample("PUT", SETTINGS, "require_mfa").toString();
    }

    private static JsonNode settingsView() {
        return C12.responseExample("GET", SETTINGS, 200, "cloud");
    }

    private HttpResponse<String> putSettings(TestBrowser browser, String body, Map<String, String> headers) {
        return browser.request("PUT", SETTINGS, body, true, headers);
    }

    private static Map<String, String> sameOriginWithMatch() {
        return Map.of("Sec-Fetch-Site", "same-origin", "If-Match", ETAG);
    }

    @Test
    void theSettingsAreShownToAnAdminWithTheirBoundsAndTheirEtag() {
        stub("GET", GATEWAY_SETTINGS, 200, settingsView().toString(), "ETag", ETAG);

        HttpResponse<String> response = admin().get(SETTINGS);

        C12.assertResponse("GET", SETTINGS, response);
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(response.body())).isEqualTo(settingsView());
        assertThat(etagOf(response)).isEqualTo(ETAG);
        assertThat(sent(GATEWAY_SETTINGS).getFirst().getHeader("Authorization")).startsWith("Bearer xt-mcp-gateway-admin-");
    }

    @Test
    void aSettingsDocumentThatBreaksTheClosedSchemaIsAnUpstreamFailure() {
        ObjectNode view = (ObjectNode) settingsView().deepCopy();
        view.put("adminMfaMaxAge", 5000);
        stub("GET", GATEWAY_SETTINGS, 200, view.toString(), "ETag", ETAG);
        assertThat(admin().get(SETTINGS).statusCode()).as("window out of the contract range").isEqualTo(503);

        view = (ObjectNode) settingsView().deepCopy();
        view.put("secret", "x");
        stub("GET", GATEWAY_SETTINGS, 200, view.toString(), "ETag", ETAG);
        assertThat(admin().get(SETTINGS).statusCode()).as("an unknown field").isEqualTo(503);

        view = (ObjectNode) settingsView().deepCopy();
        view.put("adminMfaOff", false);
        stub("GET", GATEWAY_SETTINGS, 200, view.toString(), "ETag", ETAG);
        assertThat(admin().get(SETTINGS).statusCode()).as("adminMfaOff is only ever true").isEqualTo(503);

        view = (ObjectNode) settingsView().deepCopy();
        view.put("adminMfaOff", true);
        stub("GET", GATEWAY_SETTINGS, 200, view.toString(), "ETag", ETAG);
        HttpResponse<String> off = admin().get(SETTINGS);
        assertThat(off.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(off.body()).get("adminMfaOff").asBoolean()).isTrue();
    }

    @Test
    void aUserWithoutTheAdminGroupGetsForbiddenAndNothingIsSentUpstream() {
        TestBrowser alice = login(ALICE, Instant.now());
        alice.get("/api/v1/me");

        HttpResponse<String> read = alice.get(SETTINGS);
        HttpResponse<String> write = putSettings(alice, settingsBody(), sameOriginWithMatch());
        HttpResponse<String> marks = alice.get(MARKS);
        HttpResponse<String> mark = alice.request("PUT", MARK_PATH, null, true, SAME_ORIGIN);
        HttpResponse<String> unmark = alice.request("DELETE", MARK_PATH, null, true, SAME_ORIGIN);

        for (HttpResponse<String> response : List.of(read, write, marks, mark, unmark)) {
            assertThat(response.statusCode()).isEqualTo(403);
            assertThat(JSON.readTree(response.body()).get("error").asString()).isEqualTo("access_denied");
        }
        C12.assertResponse("GET", SETTINGS, read);
        C12.assertResponse("PUT", SETTINGS, write);
        assertThat(sent(GATEWAY_SETTINGS)).isEmpty();
        assertThat(sent("/admin/v1/always-confirm")).isEmpty();
        assertThat(sent(GATEWAY_MARK)).isEmpty();
    }

    @Test
    void aWriteGoesThroughWithItsBodyAndIfMatchAndAnswersWithTheNewEtag() {
        String newEtag = "\"Qm4Rt7NpVk21xYzB\"";
        stub("PUT", GATEWAY_SETTINGS, 200, settingsView().toString(), "ETag", newEtag);

        HttpResponse<String> response = putSettings(admin(), settingsBody(), sameOriginWithMatch());

        C12.assertResponse("PUT", SETTINGS, response);
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(etagOf(response)).isEqualTo(newEtag);
        LoggedRequest forwarded = sent(GATEWAY_SETTINGS).getLast();
        assertThat(forwarded.getHeader("If-Match")).isEqualTo(ETAG);
        assertThat(JSON.readTree(forwarded.getBodyAsString())).isEqualTo(JSON.readTree(settingsBody()));
    }

    @Test
    void aWriteWithoutIfMatchIs428AndAMalformedOneIs400BeforeAnythingIsSent() {
        TestBrowser admin = admin();

        HttpResponse<String> missing = putSettings(admin, settingsBody(), SAME_ORIGIN);
        HttpResponse<String> malformed = putSettings(admin, settingsBody(),
                Map.of("Sec-Fetch-Site", "same-origin", "If-Match", "W/\"x\""));

        assertThat(missing.statusCode()).isEqualTo(428);
        assertThat(malformed.statusCode()).isEqualTo(400);
        C12.assertResponse("PUT", SETTINGS, missing);
        C12.assertResponse("PUT", SETTINGS, malformed);
        assertThat(sent(GATEWAY_SETTINGS)).isEmpty();
    }

    @Test
    void aBodyThatIsNotTheClosedDocumentIsRefusedWithoutAnUpstreamCall() {
        TestBrowser admin = admin();
        ObjectNode extra = (ObjectNode) JSON.readTree(settingsBody());
        extra.put("adminMfaOff", true);
        ObjectNode missing = (ObjectNode) JSON.readTree(settingsBody());
        missing.remove("autoAcceptDescriptionChanges");
        ObjectNode wrongType = (ObjectNode) JSON.readTree(settingsBody());
        wrongType.put("requireMfaForAllApprovals", "yes");
        ObjectNode wrongLevel = (ObjectNode) JSON.readTree(settingsBody());
        wrongLevel.put("confirmationFloor", "all");

        for (String body : List.of(extra.toString(), missing.toString(), wrongType.toString(), wrongLevel.toString(), "[]", "")) {
            HttpResponse<String> response = putSettings(admin, body, sameOriginWithMatch());
            assertThat(response.statusCode()).as(body).isEqualTo(400);
        }
        assertThat(sent(GATEWAY_SETTINGS)).isEmpty();
    }

    @Test
    void aWriteMustComeFromThePortalPage() {
        HttpResponse<String> response = putSettings(admin(), settingsBody(), Map.of("If-Match", ETAG));

        assertThat(response.statusCode()).isEqualTo(403);
        assertThat(JSON.readTree(response.body()).get("error").asString()).isEqualTo("csrf_invalid");
        assertThat(sent(GATEWAY_SETTINGS)).isEmpty();
    }

    @Test
    void theStepUpOfTheGatewayBecomesTheStepUpOfThePortalWithTheLoginOfThePage() {
        stub("PUT", GATEWAY_SETTINGS, 401, "{\"error\":\"step_up_required\"}");
        Map<String, String> headers = Map.of("Sec-Fetch-Site", "same-origin", "If-Match", ETAG,
                "Referer", "https://mcp-gateway.internal/admin/security");

        HttpResponse<String> response = putSettings(adminWithStaleLogin(), settingsBody(), headers);

        C12.assertResponse("PUT", SETTINGS, response);
        assertThat(response.statusCode()).isEqualTo(401);
        JsonNode body = JSON.readTree(response.body());
        assertThat(body.get("error").asString()).isEqualTo("step_up_required");
        assertThat(body.get("stepUpUrl").asString()).isEqualTo("/api/v1/auth/login?stepUp=true&returnPath=/admin/security");
        assertThat(sent(GATEWAY_SETTINGS)).as("the gateway decides what loosens, so the call went there").hasSize(1);
    }

    @Test
    void aStaleEtagIs412AndTheRefusalsOfTheBoundsKeepTheirBodies() {
        TestBrowser admin = admin();

        stub("PUT", GATEWAY_SETTINGS, 412, "{\"error\":\"precondition_failed\"}");
        HttpResponse<String> stale = putSettings(admin, settingsBody(), sameOriginWithMatch());
        C12.assertResponse("PUT", SETTINGS, stale);
        assertThat(stale.statusCode()).isEqualTo(412);
        assertThat(JSON.readTree(stale.body()).get("error").asString()).isEqualTo("precondition_failed");

        stub("PUT", GATEWAY_SETTINGS, 422, "{\"error\":\"admin_mfa_max_age_out_of_range\",\"min\":300,\"max\":600}");
        HttpResponse<String> window = putSettings(admin, settingsBody(), sameOriginWithMatch());
        C12.assertResponse("PUT", SETTINGS, window);
        assertThat(window.statusCode()).isEqualTo(422);
        JsonNode windowBody = JSON.readTree(window.body());
        assertThat(windowBody.get("error").asString()).isEqualTo("admin_mfa_max_age_out_of_range");
        assertThat(windowBody.get("min").asInt()).isEqualTo(300);
        assertThat(windowBody.get("max").asInt()).isEqualTo(600);

        stub("PUT", GATEWAY_SETTINGS, 422, "{\"error\":\"confirmation_floor_below_minimum\",\"minimum\":\"destructive\"}");
        HttpResponse<String> floor = putSettings(admin, settingsBody(), sameOriginWithMatch());
        C12.assertResponse("PUT", SETTINGS, floor);
        assertThat(floor.statusCode()).isEqualTo(422);
        JsonNode floorBody = JSON.readTree(floor.body());
        assertThat(floorBody.get("error").asString()).isEqualTo("confirmation_floor_below_minimum");
        assertThat(floorBody.get("minimum").asString()).isEqualTo("destructive");

        for (String error : List.of("confirmation_default_below_floor", "confirmation_user_choice_not_allowed",
                "auto_accept_not_allowed")) {
            stub("PUT", GATEWAY_SETTINGS, 422, "{\"error\":\"" + error + "\"}");
            HttpResponse<String> response = putSettings(admin, settingsBody(), sameOriginWithMatch());
            C12.assertResponse("PUT", SETTINGS, response);
            assertThat(response.statusCode()).as(error).isEqualTo(422);
            assertThat(JSON.readTree(response.body()).get("error").asString()).isEqualTo(error);
        }

        stub("PUT", GATEWAY_SETTINGS, 422, "{\"error\":\"something_new\"}");
        assertThat(putSettings(admin, settingsBody(), sameOriginWithMatch()).statusCode())
                .as("a refusal the contract does not name").isEqualTo(503);
    }

    @Test
    void theMarksAreListedIncludingOnesWhoseToolIsGone() {
        JsonNode example = C12.responseExample("GET", MARKS, 200, "one_gone");
        stub("GET", "/admin/v1/always-confirm", 200, example.toString());

        HttpResponse<String> response = admin().get(MARKS);

        C12.assertResponse("GET", MARKS, response);
        assertThat(JSON.readTree(response.body())).isEqualTo(example);

        stub("GET", "/admin/v1/always-confirm", 200, "{\"marks\":[{\"serverId\":\"mcp-jira\",\"tool\":\"a\",\"registered\":true}]}");
        assertThat(admin().get(MARKS).statusCode()).as("registered is only ever false").isEqualTo(503);
    }

    @Test
    void aMarkIsSetWithoutAStepUpAndRefusalsKeepTheirError() {
        stub("PUT", GATEWAY_MARK, 204, "");

        HttpResponse<String> set = adminWithStaleLogin().request("PUT", MARK_PATH, null, true, SAME_ORIGIN);

        C12.assertResponse("PUT", MARK, set);
        assertThat(set.statusCode()).as("setting tightens, so a stale login is enough").isEqualTo(204);
        assertThat(sent(GATEWAY_MARK)).hasSize(1);

        for (String error : List.of("always_confirm_not_applicable", "tool_not_approved")) {
            stub("PUT", GATEWAY_MARK, 422, "{\"error\":\"" + error + "\"}");
            HttpResponse<String> refused = admin().request("PUT", MARK_PATH, null, true, SAME_ORIGIN);
            assertThat(refused.statusCode()).as(error).isEqualTo(422);
            assertThat(JSON.readTree(refused.body()).get("error").asString()).isEqualTo(error);
        }
        stub("PUT", GATEWAY_MARK, 404, "{\"error\":\"not_found_or_denied\"}");
        assertThat(admin().request("PUT", MARK_PATH, null, true, SAME_ORIGIN).statusCode()).isEqualTo(404);
    }

    @Test
    void removingAMarkLeavesTheFreshMfaToTheGatewayAndMapsItsStepUp() {
        stub("DELETE", GATEWAY_MARK, 401, "{\"error\":\"step_up_required\"}");

        HttpResponse<String> stale = adminWithStaleLogin().request("DELETE", MARK_PATH, null, true,
                Map.of("Sec-Fetch-Site", "same-origin", "Referer", "https://mcp-gateway.internal/admin/servers"));

        C12.assertResponse("DELETE", MARK, stale);
        assertThat(stale.statusCode()).isEqualTo(401);
        assertThat(JSON.readTree(stale.body()).get("stepUpUrl").asString())
                .isEqualTo("/api/v1/auth/login?stepUp=true&returnPath=/admin/servers");
        assertThat(sent(GATEWAY_MARK)).as("the window of the administrator governs, so the gateway was asked").hasSize(1);

        stub("DELETE", GATEWAY_MARK, 204, "");
        HttpResponse<String> removed = adminWithStaleLogin().request("DELETE", MARK_PATH, null, true, SAME_ORIGIN);
        C12.assertResponse("DELETE", MARK, removed);
        assertThat(removed.statusCode()).isEqualTo(204);

        stub("DELETE", GATEWAY_MARK, 401, "{\"error\":\"unauthenticated\"}");
        assertThat(admin().request("DELETE", MARK_PATH, null, true, SAME_ORIGIN).statusCode())
                .as("a 401 that is no step-up is the portal's problem").isEqualTo(503);

        HttpResponse<String> foreign = admin().request("DELETE", MARK_PATH, null, true, Map.of());
        assertThat(foreign.statusCode()).as("lifting a mark must come from the page").isEqualTo(403);
    }

    @Test
    void aGateway401ThatIsNoStepUpIsAnUpstreamFailureOnTheSettingsAndTheLevelWrites() {
        stub("PUT", GATEWAY_SETTINGS, 401, "{\"error\":\"unauthenticated\"}");
        assertThat(putSettings(admin(), settingsBody(), sameOriginWithMatch()).statusCode()).isEqualTo(503);

        stub("PUT", GATEWAY_LEVEL, 401, "{\"error\":\"unauthenticated\"}");
        TestBrowser alice = login(ALICE, Instant.now());
        alice.get("/api/v1/me");
        assertThat(alice.request("PUT", LEVEL, "{\"level\":\"writes\"}", true, SAME_ORIGIN).statusCode())
                .isEqualTo(503);
    }

    @Test
    void theOwnLevelIsOnlyWrittenFromThePortalPageAndWithTheCsrfToken() {
        stub("PUT", GATEWAY_LEVEL, 200, C12.responseExample("PUT", LEVEL, 200, "raised").toString());
        TestBrowser alice = login(ALICE, Instant.now());
        alice.get("/api/v1/me");

        HttpResponse<String> elsewhere = alice.request("PUT", LEVEL, "{\"level\":\"writes\"}", true, Map.of());
        HttpResponse<String> noToken = alice.request("PUT", LEVEL, "{\"level\":\"writes\"}", false, SAME_ORIGIN);

        assertThat(elsewhere.statusCode()).isEqualTo(403);
        assertThat(JSON.readTree(elsewhere.body()).get("error").asString()).isEqualTo("csrf_invalid");
        assertThat(noToken.statusCode()).isEqualTo(403);
        assertThat(sent(GATEWAY_LEVEL)).isEmpty();
    }

    @Test
    void aMarkOfAToolThatCannotExistIsNotFoundWithoutACall() {
        HttpResponse<String> response = admin().request("PUT",
                "/api/v1/admin/registry/servers/mcp-jira/tools/Not-A-Tool/always-confirm", null, true, SAME_ORIGIN);

        assertThat(response.statusCode()).isEqualTo(404);
        assertThat(GATEWAY.findAll(anyRequestedFor(urlPathEqualTo(
                "/admin/v1/registry/servers/mcp-jira/tools/Not-A-Tool/always-confirm")))).isEmpty();
    }

    @Test
    void theOwnLevelIsShownToEveryUserAndPassedOnUnchanged() {
        JsonNode example = C12.responseExample("GET", LEVEL, 200, "cloud");
        stub("GET", GATEWAY_LEVEL, 200, example.toString());
        TestBrowser alice = login(ALICE, Instant.now());
        alice.get("/api/v1/me");

        HttpResponse<String> response = alice.get(LEVEL);

        C12.assertResponse("GET", LEVEL, response);
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(response.body())).isEqualTo(example);

        ObjectNode broken = (ObjectNode) example.deepCopy();
        broken.put("effectiveLevel", "all");
        stub("GET", GATEWAY_LEVEL, 200, broken.toString());
        assertThat(alice.get(LEVEL).statusCode()).isEqualTo(503);
    }

    @Test
    void theOwnLevelIsWrittenAsClosedBodyAndTheRefusalsOfTheGatewayAreKept() {
        JsonNode raised = C12.responseExample("PUT", LEVEL, 200, "raised");
        stub("PUT", GATEWAY_LEVEL, 200, raised.toString());
        TestBrowser alice = login(ALICE, Instant.now());
        alice.get("/api/v1/me");

        HttpResponse<String> response = alice.request("PUT", LEVEL, "{\"level\":\"writes\"}", true, SAME_ORIGIN);
        C12.assertResponse("PUT", LEVEL, response);
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(sent(GATEWAY_LEVEL).getLast().getBodyAsString()).get("level").asString()).isEqualTo("writes");

        assertThat(alice.request("PUT", LEVEL, "{\"level\":null}", true, SAME_ORIGIN).statusCode()).isEqualTo(200);
        for (String body : List.of("{\"level\":\"all\"}", "{\"level\":\"writes\",\"x\":1}", "{}", "[]", "")) {
            assertThat(alice.request("PUT", LEVEL, body, true, SAME_ORIGIN).statusCode()).as(body).isEqualTo(400);
        }

        stub("PUT", GATEWAY_LEVEL, 409, "{\"error\":\"confirmation_level_fixed\"}");
        HttpResponse<String> fixed = alice.request("PUT", LEVEL, "{\"level\":\"writes\"}", true, SAME_ORIGIN);
        C12.assertResponse("PUT", LEVEL, fixed);
        assertThat(fixed.statusCode()).isEqualTo(409);
        assertThat(JSON.readTree(fixed.body()).get("error").asString()).isEqualTo("confirmation_level_fixed");

        stub("PUT", GATEWAY_LEVEL, 422, "{\"error\":\"confirmation_level_below_floor\"}");
        HttpResponse<String> below = alice.request("PUT", LEVEL, "{\"level\":\"none\"}", true, SAME_ORIGIN);
        C12.assertResponse("PUT", LEVEL, below);
        assertThat(below.statusCode()).isEqualTo(422);

        stub("PUT", GATEWAY_LEVEL, 401, "{\"error\":\"step_up_required\"}");
        HttpResponse<String> stepUp = alice.request("PUT", LEVEL, "{\"level\":\"none\"}", true,
                Map.of("Sec-Fetch-Site", "same-origin", "Referer", "https://mcp-gateway.internal/settings"));
        C12.assertResponse("PUT", LEVEL, stepUp);
        assertThat(stepUp.statusCode()).isEqualTo(401);
        assertThat(JSON.readTree(stepUp.body()).get("stepUpUrl").asString())
                .isEqualTo("/api/v1/auth/login?stepUp=true&returnPath=/settings");
    }
}
