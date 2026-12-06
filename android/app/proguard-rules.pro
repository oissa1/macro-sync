# Add project specific ProGuard rules here.
-keepattributes *Annotation*, Signature, InnerClasses, EnclosingMethod, SourceFile, LineNumberTable

-keep class com.omarissa.macrosync.data.** { *; }
-keepclassmembers class * {
    @kotlinx.serialization.SerialName <fields>;
}
-keep,includedescriptorclasses class com.omarissa.macrosync.**$$serializer { *; }
-keepclassmembers class com.omarissa.macrosync.** {
    *** Companion;
}
-keepclasseswithmembers class com.omarissa.macrosync.** {
    kotlinx.serialization.KSerializer serializer(...);
}

-dontwarn okhttp3.**
-dontwarn okio.**
