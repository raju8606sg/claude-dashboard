package com.claudedashboard;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.io.*;
import java.nio.file.*;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.CopyOnWriteArrayList;

@RestController
@RequestMapping("/api")
@CrossOrigin(origins = "*")
public class AuthorizeController {

    private static final String USAGE_JSON = "src/main/resources/static/usage-data.json";
    private static final String PROFILES_JSON = "playwright/profiles.json";
    private static final String AUTHORIZE_SCRIPT = "playwright/scripts/authorize.js";

    /** Tracks the last N profiles that were issued a token, to avoid repeating them. */
    private static final int RECENT_LIMIT = 5;
    private final Deque<String> recentProfiles = new ArrayDeque<>();

    /** In-memory history of authorized sessions (reset on app restart or scrape). */
    private final List<Map<String, Object>> authHistory = new CopyOnWriteArrayList<>();

    // ── POST /api/authorize ──────────────────────────────────────────────────
    @PostMapping("/authorize")
    public ResponseEntity<Map<String, Object>> authorize(@RequestBody Map<String, String> body) {
        String authUrl = body.get("url");
        if (authUrl == null || authUrl.isBlank()) {
            return ResponseEntity.badRequest().body(Map.of("error", "url is required"));
        }
        // Strip all whitespace/newlines injected by terminal word-wrap when copying long URLs
        authUrl = authUrl.replaceAll("\\s+", "");

        try {
            BestProfile best;
            String requestedProfile = body.get("profile");
            if (requestedProfile != null && !requestedProfile.isBlank()) {
                // Use the explicitly selected profile
                best = findProfileByName(requestedProfile.trim());
                if (best == null) {
                    return ResponseEntity.badRequest()
                            .body(Map.of("error", "Profile '" + requestedProfile + "' not found or unavailable"));
                }
            } else {
                // Auto-select: lowest combined usage, excluding recently used
                best = findBestProfile(new HashSet<>(recentProfiles));
                if (best == null) {
                    recentProfiles.clear();
                    best = findBestProfile(Collections.emptySet());
                }
                if (best == null) {
                    return ResponseEntity.internalServerError()
                            .body(Map.of("error", "No profiles available in usage-data.json"));
                }
            }

            // 2. Run authorize.js with the auth URL and chosen profile dir
            String token = runAuthorizeScript(best.dir, authUrl);

            // 3. Record this profile as recently used
            recentProfiles.addLast(best.name);
            if (recentProfiles.size() > RECENT_LIMIT) {
                recentProfiles.removeFirst();
            }

            Map<String, Object> result = new LinkedHashMap<>();
            result.put("profile", best.name);
            result.put("profileDir", best.dir);
            result.put("sessionPct", best.sessionPct);
            result.put("weeklyPct", best.weeklyPct);
            result.put("token", token);
            result.put("status", "success");

            // Record in history
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("profile", best.name);
            entry.put("authorizedAt", Instant.now().toString());
            authHistory.add(entry);

            return ResponseEntity.ok(result);

        } catch (Exception e) {
            return ResponseEntity.internalServerError()
                    .body(Map.of("error", e.getMessage(), "status", "failed"));
        }
    }

    // ── GET /api/authorize/history ───────────────────────────────────────────
    @GetMapping("/authorize/history")
    public ResponseEntity<List<Map<String, Object>>> getHistory() {
        List<Map<String, Object>> sorted = new ArrayList<>(authHistory);
        sorted.sort(Comparator.comparing(m -> m.get("authorizedAt").toString()));
        Collections.reverse(sorted); // newest first
        return ResponseEntity.ok(sorted);
    }

    // ── Clear history (called by ScrapeController on scrape start) ───────────
    public void clearHistory() {
        authHistory.clear();
    }

    // ── Find a specific profile by name ──────────────────────────────────────
    private BestProfile findProfileByName(String name) throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        JsonNode usageRoot = mapper.readTree(Paths.get(USAGE_JSON).toFile());
        JsonNode profilesArr = mapper.readTree(Paths.get(PROFILES_JSON).toFile());

        Map<String, String> nameToDir = new HashMap<>();
        for (JsonNode p : profilesArr) {
            nameToDir.put(p.get("name").asText(), p.get("dir").asText());
        }

        for (JsonNode acc : usageRoot.get("accounts")) {
            if (name.equals(acc.path("name").asText(""))) {
                String dir = nameToDir.get(name);
                if (dir == null) return null;
                return new BestProfile(name, dir,
                        acc.path("sessionPct").asInt(0),
                        acc.path("weeklyPct").asInt(0));
            }
        }
        return null;
    }

    // ── Find the profile with lowest combined session+weekly usage ────────────
    private BestProfile findBestProfile(Set<String> exclude) throws Exception {
        ObjectMapper mapper = new ObjectMapper();

        // Read usage-data.json
        Path usagePath = Paths.get(USAGE_JSON);
        JsonNode usageRoot = mapper.readTree(usagePath.toFile());
        JsonNode accounts = usageRoot.get("accounts");

        // Read profiles.json to get dir mapping
        Path profilesPath = Paths.get(PROFILES_JSON);
        JsonNode profilesArr = mapper.readTree(profilesPath.toFile());

        // Build name→dir map
        Map<String, String> nameToDir = new HashMap<>();
        for (JsonNode p : profilesArr) {
            nameToDir.put(p.get("name").asText(), p.get("dir").asText());
        }

        // Sort accounts by sessionPct + weeklyPct ascending, skip needs_login/error and recently used
        List<JsonNode> sorted = new ArrayList<>();
        for (JsonNode acc : accounts) {
            String status = acc.path("status").asText("");
            String name = acc.path("name").asText("");
            if (!status.equals("needs_login") && !status.equals("error") && !exclude.contains(name)) {
                sorted.add(acc);
            }
        }
        sorted.sort(Comparator.comparingInt(a ->
                a.path("sessionPct").asInt(0) + a.path("weeklyPct").asInt(0)));

        // Pick the first one that has a known dir
        for (JsonNode acc : sorted) {
            String name = acc.get("name").asText();
            String dir = nameToDir.get(name);
            if (dir != null) {
                return new BestProfile(
                        name, dir,
                        acc.path("sessionPct").asInt(0),
                        acc.path("weeklyPct").asInt(0)
                );
            }
        }
        return null;
    }

    // ── Shell out to Node script, capture stdout (the token) ─────────────────
    private String runAuthorizeScript(String profileDir, String authUrl) throws Exception {
        ProcessBuilder pb = new ProcessBuilder(
                "node", AUTHORIZE_SCRIPT, profileDir, authUrl
        );
        pb.redirectErrorStream(false);
        pb.directory(new File("."));

        Process proc = pb.start();

        // Read stdout (token JSON)
        StringBuilder stdout = new StringBuilder();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(proc.getInputStream()))) {
            String line;
            while ((line = br.readLine()) != null) stdout.append(line).append("\n");
        }

        // Read stderr for logging
        try (BufferedReader br = new BufferedReader(new InputStreamReader(proc.getErrorStream()))) {
            String line;
            while ((line = br.readLine()) != null) System.err.println("[authorize.js] " + line);
        }

        int exit = proc.waitFor();
        String out = stdout.toString().trim();

        if (exit != 0) throw new RuntimeException("authorize.js exited " + exit + ": " + out);

        // Parse the JSON output from the script
        ObjectMapper mapper = new ObjectMapper();
        JsonNode result = mapper.readTree(out);
        if (result.has("error")) throw new RuntimeException(result.get("error").asText());
        return result.path("token").asText("");
    }

    // ── Simple holder ─────────────────────────────────────────────────────────
    private static class BestProfile {
        final String name, dir;
        final int sessionPct, weeklyPct;
        BestProfile(String name, String dir, int sessionPct, int weeklyPct) {
            this.name = name; this.dir = dir;
            this.sessionPct = sessionPct; this.weeklyPct = weeklyPct;
        }
    }
}
