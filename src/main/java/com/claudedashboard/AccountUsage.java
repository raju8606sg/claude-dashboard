package com.claudedashboard;

import jakarta.persistence.*;
import java.time.LocalDateTime;

@Entity
@Table(name = "account_usage")
public class AccountUsage {

    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    private Long dbId;

    @Column(unique = true)
    private Integer profileId;   // id from profiles.json — used as upsert key

    private String  name;
    private String  email;
    private Integer sessionPct;
    private String  sessionReset;
    private Integer weeklyPct;
    private String  weeklyReset;
    private Integer sonnetPct;
    private String  status;
    private String  lastSeen;
    private LocalDateTime updatedAt;

    // ── getters / setters ────────────────────────────────────────────────────

    public Long    getDbId()        { return dbId; }
    public Integer getProfileId()   { return profileId; }
    public String  getName()        { return name; }
    public String  getEmail()       { return email; }
    public Integer getSessionPct()  { return sessionPct; }
    public String  getSessionReset(){ return sessionReset; }
    public Integer getWeeklyPct()   { return weeklyPct; }
    public String  getWeeklyReset() { return weeklyReset; }
    public Integer getSonnetPct()   { return sonnetPct; }
    public String  getStatus()      { return status; }
    public String  getLastSeen()    { return lastSeen; }
    public LocalDateTime getUpdatedAt() { return updatedAt; }

    public void setProfileId(Integer v)   { this.profileId   = v; }
    public void setName(String v)         { this.name        = v; }
    public void setEmail(String v)        { this.email       = v; }
    public void setSessionPct(Integer v)  { this.sessionPct  = v; }
    public void setSessionReset(String v) { this.sessionReset = v; }
    public void setWeeklyPct(Integer v)   { this.weeklyPct   = v; }
    public void setWeeklyReset(String v)  { this.weeklyReset  = v; }
    public void setSonnetPct(Integer v)   { this.sonnetPct   = v; }
    public void setStatus(String v)       { this.status      = v; }
    public void setLastSeen(String v)     { this.lastSeen    = v; }
    public void setUpdatedAt(LocalDateTime v) { this.updatedAt = v; }
}
