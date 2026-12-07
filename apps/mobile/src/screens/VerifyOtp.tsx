// src/screens/VerifyOtp.tsx  ("Verify Your Email")
// Opened after Login (and Google sign-in). The user types the 6-digit code, then Verify signs them in.
//
// The code is checked by the backend (POST /auth/otp/verify). Resend Code uses POST /auth/otp/request.
import { ComponentRef, useEffect, useRef, useState } from "react";
import {
  Pressable,
  Text,
  TextInput,
  View,
} from "react-native";
import Button from "../components/Button";
import Screen from "../components/Screen";
import {
  fontSize,
  fontWeight,
  radius,
  spacing,
} from "../constants/theme";
import { ApiError, resendCode, saveSession, verifyCode } from "../lib/api";
import { createStyles } from "../lib/ThemeContext";
import { useApp } from "../lib/AppContext";

const CODE_LENGTH = 6;
const RESEND_SECONDS = 45;

// ---------- Screen ----------

type Props = {
  email: string;
  via?: string; // "login" | "google" (for later use, e.g. different wording)
  go: (path: string) => void;
};

export default function VerifyOtp({ email, go }: Props) {
  const styles = useStyles();
  const app = useApp();

  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(RESEND_SECONDS);
  const [focused, setFocused] = useState(true);
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);

  // Resend countdown
  useEffect(() => {
    if (secondsLeft <= 0) return;
    const id = setTimeout(() => setSecondsLeft((s) => s - 1), 1000);
    return () => clearTimeout(id);
  }, [secondsLeft]);

  const shownEmail = email || "your email";

  async function handleVerify() {
    if (code.length < CODE_LENGTH) {
      setError(`Enter the ${CODE_LENGTH}-digit code`);
      return;
    }
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const result = await verifyCode(email, code);
      // Verified: remember the sign-in on this device, then open the Dashboard at "/"
      await saveSession(result);
      app.login(result.user.email);
      go("/");
    } catch (err) {
      if (err instanceof ApiError && err.code === "otp_invalid") {
        setError("That code is not correct or has expired. Try again or resend the code.");
      } else if (err instanceof ApiError && err.code === "otp_locked") {
        setError("Too many wrong tries (3 allowed). Tap Resend Code to get a new one.");
        setCode("");
      } else {
        setError(err instanceof ApiError ? err.message : "Could not verify the code. Check your connection.");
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
      const r = await resendCode(email);
      setCode("");
      setNotice("A new code was sent.");
      setSecondsLeft(r.resendAfterSeconds || RESEND_SECONDS);
    } catch (err) {
      if (err instanceof ApiError && err.code === "otp_cooldown" && err.retryAfterSeconds) {
        setSecondsLeft(err.retryAfterSeconds);
      } else {
        setError(err instanceof ApiError ? err.message : "Could not send a new code. Try again.");
      }
    }
    inputRef.current?.focus();
  }

  return (
    <Screen
      auth={{
        title: "Verify Your Email",
        subtitle: `Enter the ${CODE_LENGTH}-digit code sent to ${shownEmail}`,
        onBack: () => go("/login"),
      }}
    >
      <View style={styles.form}>
        {/* The 6 boxes. One invisible input sits on top and receives the typing. */}
        <View style={styles.boxesWrap}>
          <View style={styles.boxes} pointerEvents="none">
            {Array.from({ length: CODE_LENGTH }).map((_, i) => {
              const digit = code[i] ?? "";
              const isActive =
                focused && i === Math.min(code.length, CODE_LENGTH - 1);
              return (
                <View
                  key={i}
                  style={[
                    styles.box,
                    isActive && styles.boxActive,
                    !!error && styles.boxError,
                  ]}
                >
                  <Text style={styles.digit}>{digit}</Text>
                </View>
              );
            })}
          </View>

          <TextInput
            ref={inputRef}
            value={code}
            onChangeText={(t) => {
              setCode(t.replace(/\D/g, "").slice(0, CODE_LENGTH));
              setError(null);
              setNotice(null);
            }}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            keyboardType="number-pad"
            maxLength={CODE_LENGTH}
            autoFocus
            textContentType="oneTimeCode"
            autoComplete="sms-otp"
            accessibilityLabel={`${CODE_LENGTH}-digit verification code`}
            caretHidden
            style={styles.hiddenInput}
          />
        </View>

        {error ? <Text style={styles.error}>{error}</Text> : null}
        {notice && !error ? <Text style={styles.notice}>{notice}</Text> : null}

        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: secondsLeft > 0 }}
          disabled={secondsLeft > 0}
          hitSlop={10}
          onPress={handleResend}
          style={styles.resend}
        >
          <Text
            style={[styles.resendText, secondsLeft > 0 && styles.resendWaiting]}
          >
            {secondsLeft > 0
              ? `Resend Code (${formatClock(secondsLeft)})`
              : "Resend Code"}
          </Text>
        </Pressable>

        <Button
          label="Verify"
          onPress={handleVerify}
          loading={loading}
          disabled={code.length < CODE_LENGTH}
          style={styles.button}
        />
      </View>
    </Screen>
  );
}

function formatClock(totalSeconds: number): string {
  const m = String(Math.floor(totalSeconds / 60)).padStart(2, "0");
  const s = String(totalSeconds % 60).padStart(2, "0");
  return `${m}:${s}`;
}

const useStyles = createStyles((colors) => ({
  form: {
    gap: spacing.md,
  },

  boxesWrap: {
    position: "relative",
  },
  boxes: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  box: {
    flex: 1,
    height: 56,
    maxWidth: 52,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.field,
    alignItems: "center",
    justifyContent: "center",
  },
  boxActive: {
    borderColor: colors.primary,
    backgroundColor: colors.surface,
  },
  boxError: {
    borderColor: colors.danger,
  },
  digit: {
    fontSize: fontSize.title,
    fontWeight: fontWeight.bold,
    color: colors.text,
  },
  // Covers the boxes, so tapping a box focuses the real input
  hiddenInput: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    opacity: 0.02,
    color: "transparent",
    fontSize: 16,
  },

  error: {
    fontSize: fontSize.small,
    color: colors.danger,
    textAlign: "center",
  },
  notice: {
    fontSize: fontSize.small,
    color: colors.primary,
    textAlign: "center",
  },

  resend: {
    alignSelf: "center",
  },
  resendText: {
    fontSize: fontSize.small,
    fontWeight: fontWeight.bold,
    color: colors.primary,
    textDecorationLine: "underline",
  },
  resendWaiting: {
    color: colors.primaryDark,
    fontWeight: fontWeight.medium,
  },

  button: {
    marginTop: spacing.xs,
  },
}));
