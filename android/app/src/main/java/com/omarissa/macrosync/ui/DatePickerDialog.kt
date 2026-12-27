package com.omarissa.macrosync.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowLeft
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import com.omarissa.macrosync.ui.theme.SyncPrimaryBrand
import java.time.LocalDate
import java.time.Month
import java.time.YearMonth
import java.time.format.TextStyle
import java.time.temporal.ChronoUnit
import java.util.Locale

private val WEEKDAY_LABELS = listOf("Su", "Mo", "Tu", "We", "Th", "Fr", "Sa")

internal fun calculateDayOffset(targetDate: LocalDate, today: LocalDate, minOffset: Int): Int {
    return ChronoUnit.DAYS.between(today, targetDate)
        .coerceIn(minOffset.toLong(), 0L)
        .toInt()
}

internal fun buildCalendarMonthCells(yearMonth: YearMonth): List<LocalDate?> {
    val leadingNulls = yearMonth.atDay(1).dayOfWeek.value % 7
    val days = (1..yearMonth.lengthOfMonth()).map { yearMonth.atDay(it) }
    val rawSize = leadingNulls + days.size
    val trailingNulls = (7 - (rawSize % 7)) % 7
    return buildList(rawSize + trailingNulls) {
        repeat(leadingNulls) { add(null) }
        addAll(days)
        repeat(trailingNulls) { add(null) }
    }
}

internal fun isDateSelectable(date: LocalDate, minDate: LocalDate, maxDate: LocalDate): Boolean {
    return !date.isBefore(minDate) && !date.isAfter(maxDate)
}

internal fun isMonthSelectable(yearMonth: YearMonth, minDate: LocalDate, maxDate: LocalDate): Boolean {
    return !yearMonth.isBefore(YearMonth.from(minDate)) && !yearMonth.isAfter(YearMonth.from(maxDate))
}

@Composable
internal fun FoodLogDatePickerDialog(
    selectedDate: LocalDate,
    minDate: LocalDate,
    maxDate: LocalDate,
    onDismiss: () -> Unit,
    onSelectDate: (LocalDate) -> Unit
) {
    val minMonth = YearMonth.from(minDate)
    val maxMonth = YearMonth.from(maxDate)
    var displayedMonth by remember(selectedDate) { mutableStateOf(YearMonth.from(selectedDate)) }
    var showMonthGrid by remember { mutableStateOf(false) }
    var displayedYear by remember(selectedDate) { mutableIntStateOf(selectedDate.year) }

    Dialog(onDismissRequest = onDismiss) {
        Surface(
            modifier = Modifier
                .fillMaxWidth()
                .widthIn(max = 328.dp),
            shape = RoundedCornerShape(18.dp),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant),
            tonalElevation = 6.dp
        ) {
            Column(modifier = Modifier.padding(16.dp)) {
                if (!showMonthGrid) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        IconButton(
                            onClick = { displayedMonth = displayedMonth.minusMonths(1) },
                            enabled = displayedMonth.isAfter(minMonth)
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.KeyboardArrowLeft,
                                contentDescription = "Previous month"
                            )
                        }

                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable(
                                    role = Role.Button,
                                    onClickLabel = "Choose month and year"
                                ) {
                                    displayedYear = displayedMonth.year
                                    showMonthGrid = true
                                }
                                .padding(horizontal = 12.dp, vertical = 8.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(
                                text = "${displayedMonth.month.getDisplayName(TextStyle.FULL, Locale.US)} ${displayedMonth.year}",
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.onSurface
                            )
                        }

                        IconButton(
                            onClick = { displayedMonth = displayedMonth.plusMonths(1) },
                            enabled = displayedMonth.isBefore(maxMonth)
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                                contentDescription = "Next month"
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(4.dp))

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        WEEKDAY_LABELS.forEach { label ->
                            Text(
                                text = label,
                                modifier = Modifier
                                    .weight(1f)
                                    .padding(vertical = 4.dp),
                                textAlign = TextAlign.Center,
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(4.dp))

                    val weeks = remember(displayedMonth) {
                        buildCalendarMonthCells(displayedMonth).chunked(7)
                    }
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(min = 250.dp),
                        verticalArrangement = Arrangement.spacedBy(2.dp)
                    ) {
                        weeks.forEach { week ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                week.forEach { date ->
                                    if (date == null) {
                                        Spacer(
                                            modifier = Modifier
                                                .weight(1f)
                                                .height(40.dp)
                                        )
                                    } else {
                                        val selectable = isDateSelectable(date, minDate, maxDate)
                                        val isSelected = date == selectedDate
                                        val isToday = date == maxDate
                                        val cellShape = RoundedCornerShape(8.dp)
                                        val bgColor = if (isSelected) {
                                            MaterialTheme.colorScheme.secondaryContainer
                                        } else {
                                            Color.Transparent
                                        }
                                        val borderModifier = when {
                                            isSelected -> Modifier.border(1.dp, SyncPrimaryBrand, cellShape)
                                            isToday -> Modifier.border(
                                                1.dp,
                                                MaterialTheme.colorScheme.primary.copy(alpha = 0.45f),
                                                cellShape
                                            )
                                            else -> Modifier
                                        }
                                        val textColor = when {
                                            isSelected -> MaterialTheme.colorScheme.onSecondaryContainer
                                            !selectable -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.30f)
                                            else -> MaterialTheme.colorScheme.onSurface
                                        }
                                        val fontWeight = when {
                                            isSelected -> FontWeight.SemiBold
                                            isToday -> FontWeight.Medium
                                            else -> FontWeight.Normal
                                        }
                                        Box(
                                            modifier = Modifier
                                                .weight(1f)
                                                .height(40.dp)
                                                .padding(1.dp)
                                                .clip(cellShape)
                                                .background(bgColor)
                                                .then(borderModifier)
                                                .clickable(
                                                    enabled = selectable,
                                                    role = Role.Button
                                                ) { onSelectDate(date) },
                                            contentAlignment = Alignment.Center
                                        ) {
                                            Text(
                                                text = date.dayOfMonth.toString(),
                                                style = MaterialTheme.typography.bodySmall,
                                                fontWeight = fontWeight,
                                                color = textColor
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if (selectedDate != maxDate) {
                        Spacer(modifier = Modifier.height(8.dp))
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        Box(
                            modifier = Modifier.fillMaxWidth(),
                            contentAlignment = Alignment.Center
                        ) {
                            TextButton(onClick = { onSelectDate(maxDate) }) {
                                Text(
                                    text = "Today",
                                    color = MaterialTheme.colorScheme.primary,
                                    fontWeight = FontWeight.Medium
                                )
                            }
                        }
                    }
                } else {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        IconButton(
                            onClick = { displayedYear = (displayedYear - 1).coerceAtLeast(minDate.year) },
                            enabled = displayedYear > minDate.year
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.KeyboardArrowLeft,
                                contentDescription = "Previous year"
                            )
                        }

                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(8.dp))
                                .clickable(
                                    role = Role.Button,
                                    onClickLabel = "Return to calendar"
                                ) { showMonthGrid = false }
                                .padding(horizontal = 12.dp, vertical = 8.dp),
                            contentAlignment = Alignment.Center
                        ) {
                            Text(
                                text = displayedYear.toString(),
                                style = MaterialTheme.typography.titleSmall,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.onSurface
                            )
                        }

                        IconButton(
                            onClick = { displayedYear = (displayedYear + 1).coerceAtMost(maxDate.year) },
                            enabled = displayedYear < maxDate.year
                        ) {
                            Icon(
                                imageVector = Icons.AutoMirrored.Filled.KeyboardArrowRight,
                                contentDescription = "Next year"
                            )
                        }
                    }

                    Spacer(modifier = Modifier.height(8.dp))

                    val monthRows = remember { Month.entries.chunked(3) }
                    Column(
                        modifier = Modifier.fillMaxWidth(),
                        verticalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        monthRows.forEach { rowMonths ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(6.dp)
                            ) {
                                rowMonths.forEach { month ->
                                    val ym = YearMonth.of(displayedYear, month)
                                    val selectable = isMonthSelectable(ym, minDate, maxDate)
                                    val isSelected = ym == displayedMonth
                                    val cellShape = RoundedCornerShape(8.dp)
                                    val bgColor = if (isSelected) {
                                        MaterialTheme.colorScheme.secondaryContainer
                                    } else {
                                        Color.Transparent
                                    }
                                    val borderModifier = if (isSelected) {
                                        Modifier.border(1.dp, SyncPrimaryBrand, cellShape)
                                    } else {
                                        Modifier
                                    }
                                    val textColor = when {
                                        isSelected -> MaterialTheme.colorScheme.onSecondaryContainer
                                        !selectable -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.30f)
                                        else -> MaterialTheme.colorScheme.onSurface
                                    }
                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
                                            .height(42.dp)
                                            .clip(cellShape)
                                            .background(bgColor)
                                            .then(borderModifier)
                                            .clickable(
                                                enabled = selectable,
                                                role = Role.Button
                                            ) {
                                                displayedMonth = ym
                                                showMonthGrid = false
                                            },
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Text(
                                            text = month.getDisplayName(TextStyle.SHORT, Locale.US),
                                            style = MaterialTheme.typography.bodySmall,
                                            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                                            color = textColor
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
