package com.rayspay.payments.common;

import org.springframework.http.HttpStatus;
import tools.jackson.databind.JsonNode;

import java.util.Iterator;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Test-mode safeguard that rejects any string containing a 13–19 digit Luhn-valid sequence
 * (allowing single spaces or hyphens between digit groups) without echoing or logging the value.
 */
public final class RealCardDataGuard {

    private static final Pattern CANDIDATE_PAN = Pattern.compile("(?<!\\d)\\d(?:[ -]?\\d){12,18}(?!\\d)");
    private static final String ERROR_MESSAGE = "Real card numbers are not permitted in test mode";

    private RealCardDataGuard() {
    }

    public static void assertNoCardData(JsonNode node) {
        if (containsCardData(node)) {
            throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, "REAL_CARD_DATA_REJECTED", ERROR_MESSAGE);
        }
    }

    public static void assertNoCardData(String value) {
        if (containsCardData(value)) {
            throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, "REAL_CARD_DATA_REJECTED", ERROR_MESSAGE);
        }
    }

    public static boolean containsCardData(JsonNode node) {
        if (node == null || node.isNull()) {
            return false;
        }
        if (node.isString()) {
            return containsCardData(node.asString());
        }
        if (node.isObject()) {
            Iterator<JsonNode> values = node.values().iterator();
            while (values.hasNext()) {
                if (containsCardData(values.next())) {
                    return true;
                }
            }
            return false;
        }
        if (node.isArray()) {
            for (JsonNode element : node) {
                if (containsCardData(element)) {
                    return true;
                }
            }
        }
        return false;
    }

    public static boolean containsCardData(String value) {
        if (value == null || value.length() < 13) {
            return false;
        }
        Matcher matcher = CANDIDATE_PAN.matcher(value);
        while (matcher.find()) {
            String candidate = matcher.group();
            String digits = stripSeparators(candidate);
            if (digits.length() >= 13 && digits.length() <= 19 && passesLuhn(digits)) {
                return true;
            }
        }
        return false;
    }

    private static String stripSeparators(String input) {
        StringBuilder sb = new StringBuilder(19);
        for (int i = 0; i < input.length(); i++) {
            char c = input.charAt(i);
            if (c >= '0' && c <= '9') {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    static boolean passesLuhn(String digits) {
        int sum = 0;
        boolean doubleDigit = false;
        for (int i = digits.length() - 1; i >= 0; i--) {
            int d = digits.charAt(i) - '0';
            if (doubleDigit) {
                d *= 2;
                if (d > 9) {
                    d -= 9;
                }
            }
            sum += d;
            doubleDigit = !doubleDigit;
        }
        return sum % 10 == 0;
    }
}
