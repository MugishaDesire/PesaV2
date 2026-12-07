// src/app/new-password.tsx  (step 3 of the password reset, after the code was verified)
// Opened like this:  go(`/new-password?token=${encodeURIComponent(resetToken)}`)
import { useLocalSearchParams, useRouter } from "expo-router";
import NewPassword from "../screens/NewPassword";

export default function NewPasswordRoute() {
  const router = useRouter();
  const { token } = useLocalSearchParams<{ token?: string }>();
  return <NewPassword token={typeof token === "string" ? token : ""} go={(path) => router.push(path as never)} />;
}
