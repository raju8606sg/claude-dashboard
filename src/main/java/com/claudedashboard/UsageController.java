package com.claudedashboard;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.time.LocalDateTime;
import java.util.*;
import java.util.stream.Collectors;

@RestController
@RequestMapping("/api")
@CrossOrigin(origins = "*")
public class UsageController {

    @Autowired
    private AccountUsageRepository repository;

    // ── GET /api/usage — return all accounts sorted by name ─────────────────
    @GetMapping("/usage")
    public Map<String, Object> getUsage() {
        List<AccountUsage> rows = repository.findAll();
        rows.sort(Comparator.comparing(a -> a.getName() != null ? a.getName().toLowerCase() : ""));

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("lastUpdated", LocalDateTime.now().toString());
        result.put("accounts", rows.stream().map(this::toMap).collect(Collectors.toList()));
        return result;
    }

    // ── POST /api/usage/account — upsert one profile result ─────────────────
    @PostMapping("/usage/account")
    public ResponseEntity<Map<String, Object>> saveAccount(@RequestBody Map<String, Object> body) {
        Integer profileId = body.get("id") != null ? ((Number) body.get("id")).intValue() : null;

        // Upsert: find existing row by profileId or create new
        AccountUsage acc = (profileId != null)
                ? repository.findByProfileId(profileId).orElse(new AccountUsage())
                : new AccountUsage();

        acc.setProfileId(profileId);
        acc.setName(str(body, "name"));
        acc.setEmail(str(body, "email"));
        acc.setSessionPct(intVal(body, "sessionPct"));
        acc.setSessionReset(str(body, "sessionReset"));
        acc.setWeeklyPct(intVal(body, "weeklyPct"));
        acc.setWeeklyReset(str(body, "weeklyReset"));
        acc.setSonnetPct(intVal(body, "sonnetPct"));
        acc.setStatus(str(body, "status"));
        acc.setLastSeen(str(body, "lastSeen"));
        acc.setUpdatedAt(LocalDateTime.now());

        repository.save(acc);
        return ResponseEntity.ok(toMap(acc));
    }

    // ── DELETE /api/usage — clear all records (called on scrape start) ───────
    @DeleteMapping("/usage")
    public ResponseEntity<Void> clearUsage() {
        repository.deleteAll();
        return ResponseEntity.noContent().build();
    }

    // ── helpers ──────────────────────────────────────────────────────────────
    private Map<String, Object> toMap(AccountUsage a) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("id",           a.getProfileId() != null ? a.getProfileId() : a.getDbId());
        m.put("name",         nvl(a.getName(),        ""));
        m.put("email",        nvl(a.getEmail(),       ""));
        m.put("sessionPct",   nvl(a.getSessionPct(),  0));
        m.put("sessionReset", nvl(a.getSessionReset(),"—"));
        m.put("weeklyPct",    nvl(a.getWeeklyPct(),   0));
        m.put("weeklyReset",  nvl(a.getWeeklyReset(), "—"));
        m.put("sonnetPct",    nvl(a.getSonnetPct(),   0));
        m.put("status",       nvl(a.getStatus(),      "unknown"));
        m.put("lastSeen",     nvl(a.getLastSeen(),    "—"));
        return m;
    }

    private static String  str(Map<String,Object> b, String k) { Object v = b.get(k); return v != null ? v.toString() : null; }
    private static Integer intVal(Map<String,Object> b, String k) { Object v = b.get(k); return v instanceof Number ? ((Number)v).intValue() : null; }
    private static <T> T   nvl(T v, T def) { return v != null ? v : def; }
}
