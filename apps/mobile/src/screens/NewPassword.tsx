// src/screens/NewPassword.tsx  ("New Password" - step 3 of the password reset)
// Opened after the code was verified: go(`/new-password?token=...`). The token is the ticket the server gave in step 2.
// The user chooses a new password. Then they sign in again (with the new password and the sign-in code).
import { useState } from "react";
import { Text, View } from "react-native";
import Button from "../components/Button";
import Screen from "../components/Screen";
import TextField from "../components/TextField";
import { fontSize, spacing } from "../constants/theme";
import { ApiError, resetPassword } from "../lib/api";
import { createStyles } from "../lib/ThemeContext";

export default function NewPassword({ token, go }: { token: string; go: (path: string) => void }) {
  const styles = useStyles();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expired, setExpired] = useState(false);
  const [done, setDone] = useState(false);

  const errors: { password?: string; confirm?: string } = {};
  if (password.length < 8) errors.password = "Use at least 8 characters";
  if (confirm !== password) errors.confirm = "Passwords do not match";

  async function handleSave() {
    setSubmitted(true);
    setError(null);
    if (errors.password || errors.confirm) return;
    setLoading(true);
    try {
      await resetPassword(token, password);
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === "reset_expired") setExpired(true);
      else setError(err instanceof ApiError && err.code !== "network" ? err.message : "Could not save the password. Check your connection.");
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <Screen auth={{ title: "Password Changed", subtitle: "You can now sign in with your new password." }}>
        <View style={styles.form}>
          <Text style={styles.helper}>For your safety, you were signed out on all devices.</Text>
          <Button label="Go to Sign In" onPress={() => go("/login")} />
        </View>
      </Screen>
    );
  }

  // No ticket (page opened by hand) or the 10 minutes ran out: start again
  if (expired || !token) {
    return (
      <Screen auth={{ title: "Reset Expired", subtitle: "This reset is no longer valid. Ask for a new code to try again." }}>
        <View style={styles.form}>
          <Button label="Start Again" onPress={() => go("/forgot-password")} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen auth={{ title: "New Password", subtitle: "Code verified. Choose a new password for your account." }}>
      <View style={styles.form}>
        <TextField
          icon="lock-closed-outline"
          placeholder="New password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoCapitalize="none"
          error={submitted ? errors.password : undefined}
        />
        <TextField
          icon="lock-closed-outline"
          placeholder="Confirm new password"
          value={confirm}
          onChangeText={setConfirm}
          secureTextEntry
          autoCapitalize="none"
          error={submitted ? errors.confirm : undefined}
        />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Button label="Save Password" onPress={handleSave} loading={loading} />
      </View>
    </Screen>
  );
}

const useStyles = createStyles((colors) => ({
  form: { gap: spacing.md },
  error: { fontSize: fontSize.small, color: colors.danger, textAlign: "center" },
  helper: { fontSize: fontSize.small, color: colors.textMuted, textAlign: "center", lineHeight: 20 },
}));
