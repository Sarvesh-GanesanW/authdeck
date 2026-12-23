# Shrinker rules for apps that include this module (applied through consumerProguardFiles).

# WorkManager (the Android 13-and-older fallback) opens its Room database by reflection:
# Room.databaseBuilder instantiates WorkDatabase_Impl through its no-argument constructor. R8
# removes that constructor otherwise, and every app start then crashes in
# androidx.startup.InitializationProvider, before any AuthDeck code runs.
-keep class * extends androidx.room.RoomDatabase { <init>(); }

# WorkManager creates workers by class name with (Context, WorkerParameters); keep the class name
# and that constructor for TransferWorker and any other worker.
-keep class * extends androidx.work.ListenableWorker {
  public <init>(android.content.Context, androidx.work.WorkerParameters);
}
