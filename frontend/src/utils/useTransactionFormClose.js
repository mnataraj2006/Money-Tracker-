import { useState, useCallback } from 'react';
import { useRegisterModal } from '../context/NavigationContext';

/**
 * Centralizes Back, Android hardware back, and Discard confirmation handling
 * for transaction entry forms (Add Income / Add Expense).
 */
export function useTransactionFormClose({
  isDirty,
  onResetForm,
  onCloseScreen,
  subModals = [],
}) {
  const [showConfirmDiscard, setShowConfirmDiscard] = useState(false);

  const closeFormImmediately = useCallback(() => {
    setShowConfirmDiscard(false);
    if (onResetForm) {
      onResetForm();
    }
    if (onCloseScreen) {
      onCloseScreen();
    }
  }, [onResetForm, onCloseScreen]);

  const requestCloseTransactionForm = useCallback(() => {
    if (showConfirmDiscard) {
      setShowConfirmDiscard(false);
      return true;
    }

    for (const modal of subModals) {
      if (modal.isOpen) {
        modal.close();
        return true;
      }
    }

    if (isDirty()) {
      setShowConfirmDiscard(true);
      return true;
    }

    closeFormImmediately();
    return true;
  }, [showConfirmDiscard, subModals, isDirty, closeFormImmediately]);

  const confirmDiscardTransactionForm = useCallback(() => {
    closeFormImmediately();
  }, [closeFormImmediately]);

  const cancelDiscardTransactionForm = useCallback(() => {
    setShowConfirmDiscard(false);
  }, []);

  useRegisterModal(true, requestCloseTransactionForm);

  return {
    showConfirmDiscard,
    requestCloseTransactionForm,
    confirmDiscardTransactionForm,
    cancelDiscardTransactionForm,
  };
}
