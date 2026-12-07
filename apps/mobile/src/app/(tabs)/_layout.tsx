// src/app/(tabs)/_layout.tsx
// The tab bar lives HERE, once. Home, Expenses, Budgets and Reports are its four pages.
// "(tabs)" is only a folder name: it does not appear in the address, so Home is still "/" and Expenses is "/expenses".
import { Tabs, usePathname, useRouter } from "expo-router";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import BottomNav, { type TabKey } from "../../components/BottomNav";
import { useApp } from "../../lib/AppContext";
import { createStyles } from "../../lib/ThemeContext";

// Address of each page, and the key BottomNav uses for it
const PATHS: Record<string, TabKey> = { "/": "home", "/expenses": "expenses", "/budgets": "budgets", "/reports": "reports" };

const useStyles = createStyles((colors) => ({
  bar: {
    paddingTop: 8,
    paddingHorizontal: 16,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
}));

function TabBar() {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const app = useApp();
  const router = useRouter();
  const pathname = usePathname();

  // Signed out (Welcome page) or still loading: no bar
  if (!app.user || !app.planLoaded) return null;

  const active = PATHS[pathname] ?? "home";
  return (
    <View style={[styles.bar, { paddingBottom: Math.max(insets.bottom, 8) }]}>
      <BottomNav
        active={active}
        go={(path: string) => {
          if (PATHS[path]) router.navigate(path as never);
        }}
      />
    </View>
  );
}

export default function TabsLayout() {
  return (
    <Tabs tabBar={() => <TabBar />} screenOptions={{ headerShown: false, lazy: true }}>
      <Tabs.Screen name="index" />
      <Tabs.Screen name="expenses" />
      <Tabs.Screen name="budgets" />
      <Tabs.Screen name="reports" />
    </Tabs>
  );
}