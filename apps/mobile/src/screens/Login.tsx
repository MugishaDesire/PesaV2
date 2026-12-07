import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import { ReactNode, useState } from "react";
import { ActivityIndicator, Pressable, Text, View } from "react-native";
import Button from "../components/Button";
import Screen from "../components/Screen";
import TextField from "../components/TextField";
import { fontSize, fontWeight, radius, spacing } from "../constants/theme";
import { ApiError, logIn } from "../lib/api";
import { createStyles, useTheme } from "../lib/ThemeContext";

type Busy = null | "email" | "google";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Brand colours of the three logos (not part of the Pesa theme)
const GOOGLE_BLUE = "#4285F4";
const MS_RED = "#F25022";
const MS_GREEN = "#7FBA00";
const MS_BLUE = "#00A4EF";
const MS_YELLOW = "#FFB900";

export default function Login() {
  const { colors } = useTheme();
  const styles = useStyles();
  const router = useRouter();
  // Sign Up sends people here with  /login?created=1&email=...
  const params = useLocalSearchParams<{ created?: string; email?: string }>();
  const justCreated = params.created === "1";

  const [email, setEmail] = useState(
    typeof params.email === "string" ? params.email : "",
  );
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true); // not used yet
  const [submitted, setSubmitted] = useState(false); // errors only show after the first try
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<string | null>(
    justCreated ? "Account created. Sign in to continue." : null,
  );
  const [formError, setFormError] = useState<string | null>(null); // wrong password, server down...

  // The screens we navigate to may not exist yet, so we cast the path for now
  const go = (path: string) => router.push(path as never);

  // ---------- Validation ----------

  let emailError: string | undefined;
  if (email.trim() === "") emailError = "Enter your email";
  else if (!EMAIL_PATTERN.test(email.trim()))
    emailError = "Enter a valid email, like you@example.com";

  const passwordError = password === "" ? "Enter your password" : undefined;

  // ---------- Actions ----------

  // Password sign-in: the backend checks the password and emails a 6-digit code.
  // The code page (VerifyOtp) signs the user in once the code is verified.
  async function handleSignIn() {
    setSubmitted(true);
    setNotice(null);
    setFormError(null);
    if (emailError || passwordError) return;

    const address = email.trim().toLowerCase();
    setBusy("email");
    try {
      await logIn(address, password);
      go(`/verify?email=${encodeURIComponent(address)}&via=login`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "otp_cooldown") {
        // A code was sent a moment ago: go on to the code page
        go(`/verify?email=${encodeURIComponent(address)}&via=login`);
      } else {
        setFormError(
          err instanceof ApiError
            ? err.message
            : "Something went wrong. Try again.",
        );
      }
    } finally {
      setBusy(null);
    }
  }

  function handleGoogle() {
    setNotice(
      "Google sign-in is not available yet. Use your email and password.",
    );
  }

  function handleOtherProvider() {
    setNotice(
      "Apple and Microsoft sign-in are not available yet. Use your email or Google.",
    );
  }

  const socialBlocked = busy !== null;

  return (
    <Screen
      auth={{ title: "Welcome Back 👋", subtitle: "Sign in to continue" }}
    >
      <TextField
        icon="mail-outline"
        placeholder="Email address"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        error={submitted ? emailError : undefined}
      />

      <TextField
        icon="lock-closed-outline"
        placeholder="Password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoCapitalize="none"
        error={submitted ? passwordError : undefined}
      />

      <View style={styles.optionsRow}>
        <Pressable
          accessibilityRole="checkbox"
          accessibilityState={{ checked: remember }}
          onPress={() => setRemember(!remember)}
          hitSlop={8}
          style={styles.checkRow}
        >
          <View style={[styles.checkBox, remember && styles.checkBoxOn]}>
            {remember ? (
              <Ionicons name="checkmark" size={14} color={colors.white} />
            ) : null}
          </View>
          <Text style={styles.checkLabel}>Remember me</Text>
        </Pressable>

        <Pressable
          onPress={() => go("/forgot-password")}
          hitSlop={8}
          disabled={busy !== null}
        >
          <Text style={styles.forgot}>Forgot password?</Text>
        </Pressable>
      </View>

      {formError ? <Text style={styles.formError}>{formError}</Text> : null}

      <Button
        label="Sign In"
        onPress={handleSignIn}
        loading={busy === "email"}
        disabled={busy === "google"}
      />

      <View style={styles.dividerRow}>
        <View style={styles.line} />
        <Text style={styles.dividerText}>or continue with</Text>
        <View style={styles.line} />
      </View>

      <View style={styles.socialRow}>
        <SocialButton
          label="Continue with Google"
          onPress={handleGoogle}
          disabled={socialBlocked}
        >
          {busy === "google" ? (
            <ActivityIndicator color={GOOGLE_BLUE} />
          ) : (
            <Ionicons name="logo-google" size={22} color={GOOGLE_BLUE} />
          )}
        </SocialButton>

        <SocialButton
          label="Continue with Apple"
          onPress={handleOtherProvider}
          disabled={socialBlocked}
        >
          <Ionicons name="logo-apple" size={24} color={colors.text} />
        </SocialButton>

        <SocialButton
          label="Continue with Microsoft"
          onPress={handleOtherProvider}
          disabled={socialBlocked}
        >
          <View style={styles.msGrid}>
            <View style={[styles.msSquare, { backgroundColor: MS_RED }]} />
            <View style={[styles.msSquare, { backgroundColor: MS_GREEN }]} />
            <View style={[styles.msSquare, { backgroundColor: MS_BLUE }]} />
            <View style={[styles.msSquare, { backgroundColor: MS_YELLOW }]} />
          </View>
        </SocialButton>
      </View>

      {notice ? (
        <Text
          style={[
            styles.notice,
            notice.startsWith("Account created") && styles.noticeGood,
          ]}
        >
          {notice}
        </Text>
      ) : null}

      <View style={styles.bottomRow}>
        <Text style={styles.bottomText}>Don't have an account?</Text>
        <Pressable
          onPress={() => router.replace("/signup" as never)}
          hitSlop={8}
          disabled={busy !== null}
        >
          <Text style={styles.signUp}>Sign Up</Text>
        </Pressable>
      </View>
    </Screen>
  );
}

function SocialButton({
  label,
  onPress,
  disabled,
  children,
}: {
  label: string;
  onPress: () => void;
  disabled: boolean;
  children: ReactNode;
}) {
  const styles = useStyles();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        styles.socialButton,
        pressed && styles.socialPressed,
        disabled && styles.socialDisabled,
      ]}
    >
      {children}
    </Pressable>
  );
}

const useStyles = createStyles((colors) => ({
  optionsRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  checkRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  checkBox: {
    width: 20,
    height: 20,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  checkBoxOn: {
    borderColor: colors.primary,
    backgroundColor: colors.primary,
  },
  checkLabel: {
    fontSize: fontSize.small,
    color: colors.text,
  },
  forgot: {
    fontSize: fontSize.small,
    color: colors.primary,
    textDecorationLine: "underline",
  },
  dividerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  line: {
    flex: 1,
    height: 1,
    backgroundColor: colors.border,
  },
  dividerText: {
    fontSize: fontSize.small,
    color: colors.textMuted,
  },
  socialRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: spacing.md,
  },
  socialButton: {
    width: 68,
    height: 48,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: "center",
    justifyContent: "center",
  },
  socialPressed: {
    backgroundColor: colors.primarySoft,
  },
  socialDisabled: {
    opacity: 0.5,
  },
  msGrid: {
    width: 18,
    height: 18,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 2,
  },
  msSquare: {
    width: 8,
    height: 8,
  },
  formError: {
    fontSize: fontSize.small,
    color: colors.danger,
    textAlign: "center",
  },
  notice: {
    fontSize: fontSize.small,
    color: colors.warningText,
    textAlign: "center",
  },
  noticeGood: {
    color: colors.primary,
    fontWeight: fontWeight.bold,
  },
  bottomRow: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    gap: spacing.xs,
    marginTop: spacing.sm,
  },
  bottomText: {
    fontSize: fontSize.small,
    color: colors.text,
  },
  signUp: {
    fontSize: fontSize.small,
    fontWeight: fontWeight.bold,
    color: colors.primary,
    textDecorationLine: "underline",
  },
}));
