package com.omarissa.macrosync

import com.omarissa.macrosync.ui.MainUiState
import com.omarissa.macrosync.ui.buildCalendarMonthCells
import com.omarissa.macrosync.ui.calculateDayOffset
import com.omarissa.macrosync.ui.isDateSelectable
import com.omarissa.macrosync.ui.isMonthSelectable
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate
import java.time.YearMonth

class DatePickerCalendarTest {

    @Test
    fun calculateDayOffset_handlesTodayPastYearBoundaryAndClamping() {
        val today = LocalDate.of(2026, 12, 26)
        assertEquals(0, calculateDayOffset(today, today, MainUiState.SIGNED_IN_MIN_DAY_OFFSET))
        assertEquals(-1, calculateDayOffset(today.minusDays(1), today, MainUiState.SIGNED_IN_MIN_DAY_OFFSET))
        assertEquals(
            -360,
            calculateDayOffset(LocalDate.of(2025, 12, 31), today, MainUiState.SIGNED_IN_MIN_DAY_OFFSET)
        )
        // Future date clamps to 0 (today)
        assertEquals(0, calculateDayOffset(today.plusDays(5), today, MainUiState.SIGNED_IN_MIN_DAY_OFFSET))
        // Older than signed-out minOffset clamps to -6
        assertEquals(
            MainUiState.SIGNED_OUT_MIN_DAY_OFFSET,
            calculateDayOffset(today.minusDays(20), today, MainUiState.SIGNED_OUT_MIN_DAY_OFFSET)
        )
        // Older than signed-in minOffset clamps to -3650
        assertEquals(
            MainUiState.SIGNED_IN_MIN_DAY_OFFSET,
            calculateDayOffset(today.minusDays(4000), today, MainUiState.SIGNED_IN_MIN_DAY_OFFSET)
        )
    }

    @Test
    fun buildCalendarMonthCells_alignsSundayFirstAndPadsWeeks() {
        // November 2026 starts on Sunday (0 leading nulls, 30 days -> 35 cells)
        val nov2026 = buildCalendarMonthCells(YearMonth.of(2026, 11))
        assertEquals(0, nov2026.indexOfFirst { it != null })
        assertEquals(LocalDate.of(2026, 11, 1), nov2026[0])
        assertEquals(LocalDate.of(2026, 11, 30), nov2026[29])
        assertEquals(35, nov2026.size)
        assertTrue(nov2026.size % 7 == 0)
        assertNull(nov2026[30])
        assertNull(nov2026[34])

        // June 2026 starts on Monday (1 leading null, 30 days -> 35 cells)
        val jun2026 = buildCalendarMonthCells(YearMonth.of(2026, 6))
        assertNull(jun2026[0])
        assertEquals(LocalDate.of(2026, 6, 1), jun2026[1])
        assertEquals(35, jun2026.size)
        assertEquals(30, jun2026.count { it != null })

        // August 2026 starts on Saturday (6 leading nulls, 31 days -> 42 cells)
        val aug2026 = buildCalendarMonthCells(YearMonth.of(2026, 8))
        assertEquals(6, aug2026.takeWhile { it == null }.size)
        assertEquals(LocalDate.of(2026, 8, 1), aug2026[6])
        assertEquals(LocalDate.of(2026, 8, 31), aug2026[36])
        assertEquals(42, aug2026.size)
        assertTrue(aug2026.size % 7 == 0)

        // Leap year February 2024 has 29 days, starts on Thursday (4 leading nulls -> 35 cells)
        val feb2024 = buildCalendarMonthCells(YearMonth.of(2024, 2))
        assertEquals(4, feb2024.takeWhile { it == null }.size)
        assertEquals(29, feb2024.count { it != null })
        assertEquals(LocalDate.of(2024, 2, 29), feb2024.last { it != null })
        assertEquals(35, feb2024.size)
    }

    @Test
    fun selectabilityHelpers_respectMinAndMaxBoundaries() {
        val today = LocalDate.of(2026, 1, 2)
        val signedOutMin = today.plusDays(MainUiState.SIGNED_OUT_MIN_DAY_OFFSET.toLong()) // 2025-12-27

        // Date selectability
        assertTrue(isDateSelectable(today, signedOutMin, today))
        assertTrue(isDateSelectable(signedOutMin, signedOutMin, today))
        assertTrue(isDateSelectable(LocalDate.of(2025, 12, 31), signedOutMin, today))
        assertFalse(isDateSelectable(today.plusDays(1), signedOutMin, today))
        assertFalse(isDateSelectable(signedOutMin.minusDays(1), signedOutMin, today))

        // Month selectability across year boundary
        assertTrue(isMonthSelectable(YearMonth.of(2025, 12), signedOutMin, today))
        assertTrue(isMonthSelectable(YearMonth.of(2026, 1), signedOutMin, today))
        assertFalse(isMonthSelectable(YearMonth.of(2025, 11), signedOutMin, today))
        assertFalse(isMonthSelectable(YearMonth.of(2026, 2), signedOutMin, today))
    }
}
