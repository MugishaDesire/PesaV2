import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import Button from "../components/Button";
import Screen from "../components/Screen";
import TextField from "../components/TextField";
import { fontSize, fontWeight, radius, spacing } from "../constants/theme";
import { ApiError, forgotPassword } from "../lib/api";
import { createStyles } from "../lib/ThemeContext";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESEND_SECONDS = 45;

// ---------- Backend hook (mock for now) ----------
// Real version: POST /auth/password/forgot { email }
// The backend creates a one-time token that expires, and emails a link such as
//   https://your-app/reset-password?token=...   (or a deep link into the app)

export default function ForgotPassword({ go }: { go: (path: string) => void }) {
  const styles = useStyles();
  const [email, setEmail] = useState("");
  const [submitted, setSubmitted] = useState(false); // errors show after the first try
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  let emailError: string | undefined;
  if (email.trim() === "") emailError = "Enter your email";
  else if (!EMAIL_PATTERN.test(email.trim()))
    emailError = "Enter a valid email, like you@example.com";

  // Resend countdown
  async function send(address: string) {
    setLoading(true);
    setError(null);
    try {
      await forgotPassword(address);
      // The code is on its way: enter it together with the new password
      go(`/reset-password?email=${encodeURIComponent(address)}`);
    } catch (err) {
      setError(
        err instanceof ApiError && err.code !== "network"
          ? err.message
          : "Could not send the code. Check your connection and try again.",
      );
    } finally {
      setLoading(false);
    }
  }

  function handleSend() {
    setSubmitted(true);
    if (emailError) return;
    send(email.trim().toLowerCase());
  }

  // ---------- After sending ----------
  // ---------- Enter your email ----------
  return (
    <Screen
      auth={{
        title: "Forgot Password?",
        subtitle:
          "Enter your email address and we'll email you a 6-digit code to reset your password.",
        onBack: () => go("/login"),
      }}
    >
      <View style={styles.form}>
        <TextField
          icon="mail-outline"
          placeholder="Email address"
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          error={submitted ? emailError : undefined}
        />

        {error ? <Text style={styles.error}>{error}</Text> : null}

        <Button
          label="Send Reset Code"
          onPress={handleSend}
          loading={loading}
        />

        <Pressable
          accessibilityRole="link"
          accessibilityLabel="Back to sign in"
          hitSlop={10}
          disabled={loading}
          onPress={() => go("/login")}
          style={styles.center}
        >
          <Text style={styles.link}>Back to Sign In</Text>
        </Pressable>
      </View>
    </Screen>
  );
}

const useStyles = createStyles((colors) => ({
  form: {
    gap: spacing.md,
  },
  center: {
    alignSelf: "center",
  },
  link: {
    fontSize: fontSize.small,
    fontWeight: fontWeight.bold,
    color: colors.primary,
    textDecorationLine: "underline",
  },
  linkWaiting: {
    color: colors.primaryDark,
    fontWeight: fontWeight.medium,
  },
  plainLink: {
    fontSize: fontSize.small,
    color: colors.textMuted,
    textDecorationLine: "underline",
  },
  error: {
    fontSize: fontSize.small,
    color: colors.danger,
    textAlign: "center",
  },
  sentIcon: {
    alignSelf: "center",
    width: 72,
    height: 72,
    borderRadius: radius.pill,
    backgroundColor: colors.primarySoft,
    alignItems: "center",
    justifyContent: "center",
  },
  helper: {
    fontSize: fontSize.small,
    color: colors.textMuted,
    textAlign: "center",
    lineHeight: 20,
  },
}));
