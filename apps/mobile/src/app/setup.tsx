import { useRouter } from "expo-router";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import Button from "../components/Button";
import Card from "../components/Card";
import CategoryChip from "../components/CategoryChip";
import PaymentModal from "../components/PaymentModal";
import Screen from "../components/Screen";
import TextField from "../components/TextField";
import { fontSize, fontWeight, spacing } from "../constants/theme";
import { errorMessage, useApp } from "../lib/AppContext";
import { formatRWF, monthName, parseAmount } from "../lib/format";
import type { PaymentEvidence } from "../lib/payment";
import { createStyles } from "../lib/ThemeContext";

const SAVE_PERCENTS = [10, 20, 30];

/** 10% of 300000 -> 30000, rounded to the nearest 100 RWF */
function percentAmount(available: number, percent: number): number {
  return Math.round((available * percent) / 10000) * 100;
}

export default function Setup() {
  const styles = useStyles();
  const app = useApp();
  const router = useRouter();

  // If the user already has a plan this month, start from its numbers
  const [available, setAvailable] = useState(
    app.plan ? String(app.plan.availableAmount) : "",
  );
  const [savings, setSavings] = useState(
    app.plan ? String(app.plan.savingsAmount) : "",
  );
  const [submitted, setSubmitted] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [payOpen, setPayOpen] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [saving, setSaving] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [stage, setStage] = useState<"form" | "paid">("form");

  const [copying, setCopying] = useState(false);

  // "Start November's numbers again": the server copies last month's plan and budgets, savings unpaid
  async function handleCarryForward() {
    setCopying(true);
    setFormError(null);
    const r = await app.carryForward();
    setCopying(false);
    if ("error" in r) {
      setFormError(errorMessage(r.error));
      return;
    }
    setAvailable(String(r.plan.availableAmount));
    setSavings(String(r.plan.savingsAmount));
  }

  const availableNumber = parseAmount(available);
  const savingsNumber = parseAmount(savings);

  // ---------- Validation ----------

  let availableError: string | undefined;
  if (!availableNumber) availableError = "Enter the amount you have this month";

  let savingsError: string | undefined;
  if (!savingsNumber) savingsError = "Enter how much you want to save";
  else if (availableNumber && savingsNumber > availableNumber) {
    savingsError = "Savings cannot be more than the amount you have";
  }

  const canShowSpendable =
    availableNumber !== null &&
    savingsNumber !== null &&
    savingsNumber <= availableNumber;

  // ---------- Actions ----------

  async function handleNext() {
    setSubmitted(true);
    setFormError(null);
    if (
      availableError ||
      savingsError ||
      availableNumber === null ||
      savingsNumber === null
    ) {
      return;
    }

    setSaving(true);
    // The server saves the plan as unpaid, then we tell it the payment is being opened
    const error =
      (await app.setPlan(availableNumber, savingsNumber)) ??
      (await app.markSavingsAwaiting());
    setSaving(false);
    if (error) {
      setFormError(errorMessage(error));
      return;
    }
    setPayError(null);
    setPayOpen(true);
  }

  async function handlePaid(evidence: PaymentEvidence) {
    setVerifying(true);
    setPayError(null);
    // The server checks the pasted MTN message before it records the payment
    const error = await app.markSavingsPaid(evidence);
    setVerifying(false);
    if (error) {
      setPayError(errorMessage(error));
      return;
    }
    setPayOpen(false);
    setStage("paid");
  }

  function handleCancelPayment() {
    setPayOpen(false);
    setPayError(null);
    app.cancelSavingsPayment(); // puts the savings back to "unpaid" on the server
  }

  function handleBack() {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }

  // ---------- Step 7: savings confirmed ----------

  if (stage === "paid" && app.plan) {
    const spendable = app.plan.availableAmount - app.plan.savingsAmount;
    return (
      <Screen
        footer={
          <View style={styles.footerStack}>
            {/* The Budgets screen is built in the next file */}
            <Button
              label="Set budgets"
              onPress={() => router.replace("/budgets" as never)}
            />
            <Button
              label="Back to home"
              variant="ghost"
              onPress={() => router.replace("/")}
            />
          </View>
        }
      >
        <View style={styles.heading}>
          <Text style={styles.title}>Savings locked</Text>
        </View>

        <Card tone="highlight">
          <Text style={styles.cardText}>
            Savings of {formatRWF(app.plan.savingsAmount)} is locked for{" "}
            {monthName(app.plan.month)}.
          </Text>
        </Card>

        <Card>
          <Text style={styles.subtitle}>You can budget and spend</Text>
          <Text style={styles.amount}>{formatRWF(spendable)}</Text>
        </Card>
      </Screen>
    );
  }

  // ---------- Steps 3 to 5: the form ----------

  return (
    <Screen
      footer={
        <Button
          label="Next: pay savings"
          onPress={handleNext}
          loading={saving}
          disabled={payOpen}
        />
      }
    >
      <Pressable onPress={handleBack} hitSlop={12}>
        <Text style={styles.link}>Back</Text>
      </Pressable>

      <View style={styles.heading}>
        <Text style={styles.title}>Plan {monthName()}</Text>
        <Text style={styles.subtitle}>
          Savings come first. You pay them before setting budgets.
        </Text>
      </View>

      {!app.plan && app.previousPlan ? (
        <Card tone="highlight">
          <Text style={styles.subtitle}>
            Start {monthName()} like {monthName(app.previousPlan.month)}?
          </Text>
          <Text style={styles.warningText}>
            Available {formatRWF(app.previousPlan.availableAmount)}, savings{" "}
            {formatRWF(app.previousPlan.savingsAmount)}
            {app.previousPlan.budgetCount > 0
              ? `, ${app.previousPlan.budgetCount} budget${app.previousPlan.budgetCount === 1 ? "" : "s"}`
              : ""}
            . You still pay the savings again.
          </Text>
          <Button
            label={`Use ${monthName(app.previousPlan.month)}'s plan`}
            variant="secondary"
            onPress={handleCarryForward}
            loading={copying}
          />
        </Card>
      ) : null}

      {app.plan?.savingsStatus === "paid" ? (
        <Card tone="warning">
          <Text style={styles.warningText}>
            Savings are already paid for this month. If you change them, you
            will pay again.
          </Text>
        </Card>
      ) : null}

      <TextField
        label="Amount you have this month"
        value={available}
        onChangeText={setAvailable}
        placeholder="0"
        money
        error={submitted ? availableError : undefined}
      />

      <TextField
        label="Savings"
        value={savings}
        onChangeText={setSavings}
        placeholder="0"
        money
        error={submitted ? savingsError : undefined}
        hint={
          canShowSpendable
            ? `After savings you can spend ${formatRWF(availableNumber - savingsNumber)}`
            : undefined
        }
      />

      {availableNumber ? (
        <View style={styles.chipRow}>
          {SAVE_PERCENTS.map((p) => {
            const amount = percentAmount(availableNumber, p);
            return (
              <CategoryChip
                key={p}
                label={`Save ${p}%`}
                selected={savingsNumber === amount}
                onPress={() => setSavings(String(amount))}
              />
            );
          })}
        </View>
      ) : null}

      {formError ? (
        <Card tone="danger">
          <Text style={styles.cardText}>{formError}</Text>
        </Card>
      ) : null}

      <PaymentModal
        visible={payOpen}
        amount={savingsNumber ?? 0}
        forLabel={`${monthName()} savings`}
        verifying={verifying}
        errorText={payError}
        onPaid={handlePaid}
        onCancel={handleCancelPayment}
      />
    </Screen>
  );
}

const useStyles = createStyles((colors) => ({
  heading: {
    gap: spacing.xs,
  },
  title: {
    fontSize: fontSize.heading,
    fontWeight: fontWeight.bold,
    color: colors.text,
  },
  subtitle: {
    fontSize: fontSize.body,
    color: colors.textMuted,
  },
  link: {
    fontSize: fontSize.body,
    fontWeight: fontWeight.bold,
    color: colors.primary,
  },
  cardText: {
    fontSize: fontSize.body,
    color: colors.text,
  },
  warningText: {
    fontSize: fontSize.small,
    color: colors.warningText,
  },
  amount: {
    fontSize: fontSize.amount,
    fontWeight: fontWeight.bold,
    color: colors.primary,
  },
  chipRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  footerStack: {
    gap: spacing.sm,
  },
}));
