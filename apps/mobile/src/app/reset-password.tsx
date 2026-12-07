// src/app/reset-password.tsx  (the page opened after "Forgot password?")
// Opened like this:  go(`/reset-password?email=${encodeURIComponent(email)}`)
import { useLocalSearchParams, useRouter } from "expo-router";
import ResetPassword from "../screens/ResetPassword";

export default function ResetPasswordRoute() {
  const router = useRouter();
  const { email } = useLocalSearchParams<{ email?: string }>();
  return <ResetPassword email={typeof email === "string" ? email : ""} go={(path) => router.push(path as never)} />;
}
