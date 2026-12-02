package com.omarissa.macrosync

import com.omarissa.macrosync.data.PkceHelper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PkceHelperTest {

    @Test
    fun generateCodeVerifier_hasValidLengthAndCharset() {
        val verifier = PkceHelper.generateCodeVerifier()
        assertEquals(43, verifier.length)
        assertTrue(
            "Verifier must contain only RFC 7636 base64url unpadded characters",
            verifier.matches(Regex("^[A-Za-z0-9_-]{43,128}$"))
        )
    }

    @Test
    fun generateCodeVerifier_producesUniqueValues() {
        val first = PkceHelper.generateCodeVerifier()
        val second = PkceHelper.generateCodeVerifier()
        assertNotEquals(first, second)
    }

    @Test
    fun generateCodeChallenge_matchesRfc7636TestVector() {
        val verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        val expectedChallenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        assertEquals(expectedChallenge, PkceHelper.generateCodeChallenge(verifier))
    }
}
