# DXT Android Application

This directory will contain the Android APK for the DXT AI services application.

## Current Status

**Build Pending** - The Android APK has not been built yet.

## Future Releases

Once the Android build is complete, the APK file will be placed in this directory and automatically uploaded to GitHub Releases via the CI/CD pipeline.

## Expected Files

- `dxt-android.apk` - Android application package
- `dxt-android.aab` - Android App Bundle (for Play Store)

## Build Instructions

To build the Android application:

1. Navigate to the `dxt-android` project directory
2. Run `./gradlew assembleRelease` or `./gradlew bundleRelease`
3. Copy the generated APK/AAB to this directory
4. Commit and push to trigger the CI/CD pipeline

## Support

For build issues, contact the DXT development team.