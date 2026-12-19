package com.rayspay.payments.common;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class RealCardDataGuardTest {

    private final ObjectMapper objectMapper = new ObjectMapper();

    static String luhnValidFromPrefix(String prefixDigits) {
        for (int check = 0; check <= 9; check++) {
            String candidate = prefixDigits + check;
            if (RealCardDataGuard.passesLuhn(candidate)) {
                return candidate;
            }
        }
        throw new IllegalStateException("No Luhn check digit found");
    }

    static String luhnInvalidFromPrefix(String prefixDigits) {
        for (int check = 0; check <= 9; check++) {
            String candidate = prefixDigits + check;
            if (!RealCardDataGuard.passesLuhn(candidate)) {
                return candidate;
            }
        }
        throw new IllegalStateException("No non-Luhn check digit found");
    }

    @Test
    void detectsLuhnValid13To19DigitSequencesWithOptionalSpacesOrHyphens() {
        String pan13 = luhnValidFromPrefix("400000123456");
        String pan16 = luhnValidFromPrefix("453914880343646");
        String pan16Spaced = pan16.substring(0, 4) + " " + pan16.substring(4, 8) + " "
                + pan16.substring(8, 12) + " " + pan16.substring(12, 16);
        String pan16Hyphen = pan16.substring(0, 4) + "-" + pan16.substring(4, 8) + "-"
                + pan16.substring(8, 12) + "-" + pan16.substring(12, 16);
        String pan19 = luhnValidFromPrefix("400000123456789012");

        assertThat(RealCardDataGuard.containsCardData(pan13)).isTrue();
        assertThat(RealCardDataGuard.containsCardData(pan16)).isTrue();
        assertThat(RealCardDataGuard.containsCardData("order-" + pan16Spaced + "-end")).isTrue();
        assertThat(RealCardDataGuard.containsCardData(pan16Hyphen)).isTrue();
        assertThat(RealCardDataGuard.containsCardData(pan19)).isTrue();

        assertThatThrownBy(() -> RealCardDataGuard.assertNoCardData(pan16Hyphen))
                .isInstanceOf(ApiException.class)
                .hasMessageNotContaining(pan16Hyphen)
                .hasMessageNotContaining(pan16);
    }

    @Test
    void scansNestedJsonStringValues() {
        String pan16 = luhnValidFromPrefix("510510510510510");
        var node = objectMapper.readTree("{\"merchantReference\":\"ok\",\"nested\":{\"arr\":[\"" + pan16 + "\"]}}");
        assertThat(RealCardDataGuard.containsCardData(node)).isTrue();
    }

    @Test
    void allowsNonLuhn16DigitStringsNormalReferencesAndShortNumbers() {
        String nonLuhn16 = luhnInvalidFromPrefix("453914880343646");
        assertThat(RealCardDataGuard.containsCardData(nonLuhn16)).isFalse();
        assertThat(RealCardDataGuard.containsCardData("order-2026-12-19_abc.01")).isFalse();
        assertThat(RealCardDataGuard.containsCardData("123456789012")).isFalse(); // 12 digits
        assertThat(RealCardDataGuard.containsCardData("12345678901234567890")).isFalse(); // 20 digits
    }
}
