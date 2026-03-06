package com.claudedashboard;

import org.springframework.data.jpa.repository.JpaRepository;
import java.util.Optional;

public interface AccountUsageRepository extends JpaRepository<AccountUsage, Long> {
    Optional<AccountUsage> findByProfileId(Integer profileId);
}
