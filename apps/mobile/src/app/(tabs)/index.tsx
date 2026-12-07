// src/app/(tabs)/index.tsx  (the home page: Welcome when signed out, Dashboard when signed in)
import { useRouter } from "expo-router";
import { useCallback } from "react";
import { ActivityIndicator, View } from "react-native";
import { useApp } from "../../lib/AppContext";
import { useTheme } from "../../lib/ThemeContext";
import Dashboard from "../../screens/Dashboard";
import Welcome from "../../screens/Welcome";

export default function Home() {
  const app = useApp();
  const router = useRouter();
  const { colors } = useTheme();

  // navigate (not push): going to a page that is already open switches to it instead of stacking another copy
  const go = useCallback((path: string) => router.navigate(path as never), [router]);

  // The app is still checking whether this device already has a saved sign-in
  if (!app.ready) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.background }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }

  if (!app.user) {
    return <Welcome onLogin={() => go("/login")} />;
  }

  // Signed in: wait for this user's plan, so the Dashboard does not flash "no plan"
  if (!app.planLoaded) {
    return (
      <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.background }}>
        <ActivityIndicator color={colors.primary} />
      </View>
    );
  }
  return <Dashboard go={go} />;
}