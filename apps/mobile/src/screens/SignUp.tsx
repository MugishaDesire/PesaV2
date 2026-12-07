import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import Button from "../components/Button";
import Screen from "../components/Screen";
import TextField from "../components/TextField";
import { fontSize, fontWeight, spacing } from "../constants/theme";
import { ApiError, signUp } from "../lib/api";
import { createStyles } from "../lib/ThemeContext";

type Errors = {
  name?: string;
  email?: string;
  password?: string;
  confirm?: string;
};

export default function SignUp({ go }: { go: (path: string) => void }) {
  const styles = useStyles();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [loading, setLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null); // problems that belong to no single field

  function validate(): Errors {
    const e: Errors = {};
    if (name.trim().length < 2) e.name = "Enter your full name";
    if (!/^\S+@\S+\.\S+$/.test(email.trim()))
      e.email = "Enter a valid email address";
    if (password.length < 8) e.password = "Use at least 8 characters";
    if (confirm !== password) e.confirm = "Passwords do not match";
    return e;
  }

  async function handleSignUp() {
    const e = validate();
    setErrors(e);
    setFormError(null);
    if (Object.keys(e).length > 0) return;

    setLoading(true);
    try {
      // The backend creates the account. No code yet: the user signs in next, and the code is asked at sign-in.
      const created = await signUp(name.trim(), email.trim(), password);
      go(`/login?created=1&email=${encodeURIComponent(created.email)}`);
    } catch (err) {
      if (err instanceof ApiError && err.code === "email_taken") {
        setErrors({ email: err.message });
      } else if (
        err instanceof ApiError &&
        err.code === "invalid_input" &&
        err.fields?.length
      ) {
        const fe: Errors = {};
        for (const f of err.fields) {
          if (
            f.field === "name" ||
            f.field === "email" ||
            f.field === "password"
          )
            fe[f.field] = f.message;
        }
        setErrors(fe);
        if (Object.keys(fe).length === 0) setFormError(err.message);
      } else {
        setFormError(
          err instanceof ApiError
            ? err.message
            : "Something went wrong. Try again.",
        );
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <Screen
      auth={{
        title: "Create Account",
        subtitle: "Start managing your money today",
        onBack: () => go("/login"),
      }}
    >
      <View style={styles.form}>
        <TextField
          icon="person-outline"
          placeholder="Full Name"
          value={name}
          onChangeText={setName}
          autoCapitalize="words"
          error={errors.name}
        />
        <TextField
          icon="mail-outline"
          placeholder="Email address"
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoCapitalize="none"
          error={errors.email}
        />
        <TextField
          icon="lock-closed-outline"
          placeholder="Password"
          value={password}
          onChangeText={setPassword}
          secureTextEntry
          autoCapitalize="none"
          error={errors.password}
        />
        <TextField
          icon="lock-closed-outline"
          placeholder="Confirm Password"
          value={confirm}
          onChangeText={setConfirm}
          secureTextEntry
          autoCapitalize="none"
          error={errors.confirm}
        />

        {formError ? <Text style={styles.formError}>{formError}</Text> : null}

        <Button
          label="Sign Up"
          onPress={handleSignUp}
          loading={loading}
          style={styles.button}
        />

        <View style={styles.footerRow}>
          <Text style={styles.footerText}>Already have an account? </Text>
          <Pressable
            accessibilityRole="link"
            accessibilityLabel="Sign in"
            hitSlop={10}
            onPress={() => go("/login")}
          >
            <Text style={styles.link}>Sign In</Text>
          </Pressable>
        </View>
      </View>
    </Screen>
  );
}

const useStyles = createStyles((colors) => ({
  form: {
    gap: spacing.md,
  },
  button: {
    marginTop: spacing.sm,
  },
  formError: {
    fontSize: fontSize.small,
    color: colors.danger,
    textAlign: "center",
  },
  footerRow: {
    flexDirection: "row",
    justifyContent: "center",
    alignItems: "center",
    marginTop: spacing.xs,
  },
  footerText: {
    fontSize: fontSize.small,
    color: colors.textMuted,
  },
  link: {
    fontSize: fontSize.small,
    fontWeight: fontWeight.bold,
    color: colors.primary,
    textDecorationLine: "underline",
  },
}));
