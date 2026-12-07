package com.omarissa.macrosync

import android.app.Application
import androidx.work.ExistingPeriodicWorkPolicy
import com.omarissa.macrosync.data.SettingsStore
import com.omarissa.macrosync.sync.SyncScheduler

class MacroSyncApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        val settings = SettingsStore(this)
        if (settings.isConfigured() && settings.backgroundSyncEnabled) {
            SyncScheduler.schedulePeriodicSync(
                this,
                settings.syncIntervalMinutes,
                ExistingPeriodicWorkPolicy.KEEP
            )
        }
    }
}
