package com.claudedashboard;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.io.*;
import java.nio.file.*;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.atomic.AtomicBoolean;

@RestController
@RequestMapping("/api")
@CrossOrigin(origins = "*")
public class ScrapeController {

    @Autowired
    private AccountUsageRepository accountUsageRepository;

    @Autowired
    private AuthorizeController authorizeController;

    private final AtomicBoolean running = new AtomicBoolean(false);
    private volatile String startedAt = null;
    private volatile String finishedAt = null;
    private volatile String lastError = null;

    // ── POST /api/scrape ─────────────────────────────────────────────────────
    @PostMapping("/scrape")
    public ResponseEntity<Map<String, Object>> scrape() {
        if (running.get()) {
            return ResponseEntity.status(409).body(Map.of(
                    "error", "Scrape already running",
                    "startedAt", startedAt
            ));
        }

        // Clear all existing records so the dashboard shows fresh data
        accountUsageRepository.deleteAll();

        // Reset authorize history so the table shows 0 records until new auths happen
        authorizeController.clearHistory();

        running.set(true);
        startedAt  = Instant.now().toString();
        finishedAt = null;
        lastError  = null;

        Thread t = new Thread(() -> {
            try {
                System.out.println("[scrape] Starting Playwright test…");
                ProcessBuilder pb = new ProcessBuilder("npx", "playwright", "test");
                pb.directory(new File("playwright"));
                pb.redirectErrorStream(true);

                Process proc = pb.start();

                // Drain output so the process doesn't block
                try (BufferedReader br = new BufferedReader(new InputStreamReader(proc.getInputStream()))) {
                    String line;
                    while ((line = br.readLine()) != null) {
                        System.out.println("[scrape] " + line);
                    }
                }

                int exit = proc.waitFor();
                System.out.println("[scrape] Playwright finished (exit=" + exit + ")");
                if (exit != 0) lastError = "Playwright exited with code " + exit;

            } catch (Exception e) {
                lastError = e.getMessage();
                System.err.println("[scrape] Error: " + e.getMessage());
            } finally {
                finishedAt = Instant.now().toString();
                running.set(false);
            }
        });
        t.setDaemon(true);
        t.start();

        return ResponseEntity.accepted().body(Map.of(
                "status", "started",
                "startedAt", startedAt
        ));
    }

    // ── GET /api/scrape/status ────────────────────────────────────────────────
    @GetMapping("/scrape/status")
    public ResponseEntity<Map<String, Object>> status() {
        Map<String, Object> resp = new LinkedHashMap<>();
        resp.put("running",    running.get());
        resp.put("startedAt",  startedAt);
        resp.put("finishedAt", finishedAt);
        if (lastError != null) resp.put("error", lastError);

        // Merge live progress written by the Playwright test
        try {
            Path p = Paths.get("playwright/scrape-progress.json");
            if (Files.exists(p)) {
                JsonNode progress = new ObjectMapper().readTree(p.toFile());
                resp.put("current", progress.path("current").isNull() ? null : progress.path("current").asText());
                resp.put("done",    progress.path("done").asInt(0));
                resp.put("total",   progress.path("total").asInt(0));
            }
        } catch (Exception ignored) {}

        return ResponseEntity.ok(resp);
    }
}
