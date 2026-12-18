package com.rayspay.payments.auth;

import com.rayspay.payments.merchant.ApiKeyEntity;
import com.rayspay.payments.merchant.ApiKeyRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Optional;
import java.util.UUID;

/**
 * Authenticates test-mode merchant API keys using prefix lookup and constant-time SHA-256 comparison.
 */
@Service
public class MerchantAuthService {

    private final ApiKeyRepository apiKeyRepository;

    public MerchantAuthService(ApiKeyRepository apiKeyRepository) {
        this.apiKeyRepository = apiKeyRepository;
    }

    @Transactional(readOnly = true)
    public Optional<UUID> authenticate(String presentedKey) {
        if (!ApiKeyGenerator.hasValidFormat(presentedKey)) {
            return Optional.empty();
        }
        String prefix = ApiKeyGenerator.extractLookupPrefix(presentedKey);
        if (prefix == null) {
            return Optional.empty();
        }

        Optional<ApiKeyEntity> candidateOpt = apiKeyRepository.findByKeyPrefix(prefix);
        if (candidateOpt.isEmpty()) {
            return Optional.empty();
        }

        ApiKeyEntity candidate = candidateOpt.get();
        byte[] presentedDigest = ApiKeyGenerator.sha256Bytes(presentedKey);
        byte[] storedDigest = HexFormat.of().parseHex(candidate.getKeyHash().trim());
        boolean hashMatches = MessageDigest.isEqual(presentedDigest, storedDigest);
        if (!hashMatches || candidate.getRevokedAt() != null) {
            return Optional.empty();
        }
        return Optional.of(candidate.getMerchantId());
    }
}
