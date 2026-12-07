// src/screens/ResetPassword.tsx  ("Verify Code" - step 2 of the password reset)
// Opened after Forgot Password: go(`/reset-password?email=...`).
// The user types the 6-digit code from the email. When it is right, the server gives a ticket and we go on to the
// NewPassword page (step 3), where the new password is chosen.
import { useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import Button from "../components/Button";
import Screen from "../components/Screen";
import TextField from "../components/TextField";
import { fontSize, fontWeight, spacing } from "../constants/theme";
import { ApiError, forgotPassword, verifyResetCode } from "../lib/api";
import { createStyles } from "../lib/ThemeContext";

const RESEND_SECONDS = 45;

export default function ResetPassword({ email, go }: { email: string; go: (path: string) => void }) {
  const styles = useStyles();
  const [code, setCode] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState(RESEND_SECONDS);

  useEffect(() => {
    if (secondsLeft <= 0) return;
    const id = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [secondsLeft]);

  const codeError = code.length !== 6 ? "Enter the 6-digit code from the email" : undefined;

  async function handleVerify() {
    setSubmitted(true);
    setError(null);
    setNotice(null);
    if (codeError) return;
    setLoading(true);
    try {
      const { resetToken } = await verifyResetCode(email, code);
      go(`/new-password?token=${encodeURIComponent(resetToken)}`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "otp_invalid") {
        setError("That code is not correct or has expired. Try again or ask for a new code.");
      } else if (err instanceof ApiError && err.code === "otp_locked") {
        setError("Too many wrong tries (3 allowed). Tap Resend Code to get a new one.");
        setCode("");
      } else {
        setError(err instanceof ApiError && err.code !== "network" ? err.message : "Could not verify the code. Check your connection.");
      }
    } finally {
      setLoading(false);
    }
  }

  async function handleResend() {
    if (secondsLeft > 0) return;
    setError(null);
    setNotice(null);
    try {
      const r = await forgotPassword(email);
      setCode("");
      setNotice("A new code was sent.");
      setSecondsLeft(r.resendAfterSeconds || RESEND_SECONDS);
    } catch (err) {
      if (err instanceof ApiError && err.code === "otp_cooldown" && err.retryAfterSeconds) setSecondsLeft(err.retryAfterSeconds);
      else setError("Could not send a new code. Try again.");
    }
  }

  return (
    <Screen
      auth={{
        title: "Verify Code",
        subtitle: `Enter the 6-digit code sent to ${email || "your email"}.`,
        onBack: () => go("/forgot-password"),
      }}
    >
      <View style={styles.form}>
        <TextField
          icon="keypad-outline"
          placeholder="6-digit code"
          value={code}
          onChangeText={(t) => setCode(t.replace(/\D/g, "").slice(0, 6))}
          keyboardType="number-pad"
          maxLength={6}
          autoCapitalize="none"
          error={submitted ? codeError : undefined}
        />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        {notice ? <Text style={styles.helper}>{notice}</Text> : null}

        <Button label="Verify Code" onPress={handleVerify} loading={loading} />

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: secondsLeft > 0 }}
          disabled={secondsLeft > 0}
          hitSlop={10}
          onPress={handleResend}
          style={styles.center}
        >
          <Text style={[styles.link, secondsLeft > 0 && styles.linkWaiting]}>
            {secondsLeft > 0 ? `Resend Code (${secondsLeft}s)` : "Resend Code"}
          </Text>
        </Pressable>
      </View>
    </Screen>
  );
}

const useStyles = createStyles((colors) => ({
  form: { gap: spacing.md },
  center: { alignSelf: "center" },
  link: { fontSize: fontSize.small, fontWeight: fontWeight.bold, color: colors.primary, textDecorationLine: "underline" },
  linkWaiting: { color: colors.primaryDark, fontWeight: fontWeight.medium },
  error: { fontSize: fontSize.small, color: colors.danger, textAlign: "center" },
  helper: { fontSize: fontSize.small, color: colors.textMuted, textAlign: "center", lineHeight: 20 },
}));
