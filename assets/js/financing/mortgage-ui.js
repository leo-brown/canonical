/** Edit lender statement terms and wait for the reconciliation worker to update the calculated mortgage forecast. */
(function (root) {
  'use strict';
  root.CanonicalMortgageUI = {
    create({ $, api, getState, onUpdated }) {
      let id;
      const dialog = $('mortgage-terms-dialog'), form = $('mortgage-terms-form'), status = $('mortgage-terms-status');
      // Populate the form from the selected lender statement; use the labels appropriate to contractual or reducing-balance repayments.
      const open = mortgageId => {
        const loan = getState().actuals?.loans?.find(item => item.mortgage?.id === mortgageId);
        if (!loan) return;
        id = mortgageId;
        const terms = loan.mortgage;
        $('mortgage-terms-title').textContent = loan.name;
        const contractual = terms.repayment_style === 'contractual_balance';
        const taxArrears = terms.kind === 'tax_arrears';
        form.elements.balance.parentElement.firstChild.textContent = taxArrears ? 'Instalment balance at reference date (£)' : 'Statement balance (£)';
        form.elements.balance_as_of.parentElement.firstChild.textContent = taxArrears ? 'Balance reference date' : 'Statement date';
        form.elements.principal.parentElement.firstChild.textContent = taxArrears ? 'Original instalment estimate (£)' : 'Original principal (£)';
        form.elements.rate.parentElement.firstChild.textContent = taxArrears ? 'Additional interest rate modelled (%)' : contractual ? 'Contractual APR (%)' : 'Current annual rate (%)';
        form.elements.settled.parentElement.firstChild.textContent = contractual ? 'Instalments paid (£)' : 'Principal repaid (£)';
        form.querySelector('.muted').textContent = taxArrears ? 'Update the estimated remaining instalment balance and its reference date when the HMRC repayment agreement is available.' : contractual ? 'Use the latest lender statement to reset the contractual balance and date. Interest is included in the instalment balance.' : 'Use the latest lender statement to reset the balance and date. The forecast estimates the remaining term and reducing-balance interest from your entered terms.';
        for (const field of form.elements) if (field.name) field.value = field.name === 'balance' ? terms.statement_balance : (terms[field.name] ?? '');
        const canRenew = !contractual && !terms.open_ended;
        const renewalFields = $('mortgage-renewal-fields');
        renewalFields.hidden = !canRenew;
        renewalFields.disabled = !canRenew;
        form.elements.renewal_rate.value = terms.planned_renewal?.rate ?? '';
        form.elements.renewal_until.value = terms.planned_renewal?.ends_on ?? '';
        form.elements.balance_as_of.max = getState().actuals.as_of;
        status.textContent = '';
        if (!dialog.open) dialog.showModal();
      };
      $('mortgage-terms-close').onclick = () => dialog.close();
      // Save the terms against the current reconciliation revision and wait for the updated loan model.
      form.onsubmit = async event => {
        event.preventDefault();
        const button = form.querySelector('button[type=submit]');
        button.disabled = true;
        status.textContent = 'Saving loan terms…';
        try {
          const terms = {};
          for (const field of form.elements) if (field.name && !field.matches(':disabled')) terms[field.name] = field.type === 'number' ? (field.value === '' ? null : Number(field.value)) : field.value;
          const result = await api('monzo-reconciliation', {action:'mortgage_update',id,revision:getState().actuals.reconciliation_revision,terms});
          status.textContent = 'Saved. Updating loan forecasts…';
          for (let attempt=0;attempt<25;attempt++) {
            const progress=await api('monzo-reconciliation',{action:'status'});
            if(progress.applied_revision>=result.revision){dialog.close();await onUpdated(id);return;}
            if(progress.worker_status==='error')break;
            await new Promise(resolve=>setTimeout(resolve,3000));
          }
          status.textContent='Saved. Loan forecasts will update shortly.';
        } catch (error) {status.textContent=error.message;}
        finally {button.disabled=false;}
      };
      return {open};
    },
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
