(function (root) {
  'use strict';
  root.CanonicalMortgageUI = {
    create({ $, api, getState, onUpdated }) {
      let id;
      const dialog = $('mortgage-terms-dialog'), form = $('mortgage-terms-form'), status = $('mortgage-terms-status');
      const open = mortgageId => {
        const loan = getState().actuals?.loans?.find(item => item.mortgage?.id === mortgageId);
        if (!loan) return;
        id = mortgageId;
        const terms = loan.mortgage;
        $('mortgage-terms-title').textContent = loan.name;
        for (const field of form.elements) if (field.name) field.value = field.name === 'balance' ? terms.statement_balance : (terms[field.name] ?? '');
        form.elements.balance_as_of.max = getState().actuals.as_of;
        status.textContent = '';
        if (!dialog.open) dialog.showModal();
      };
      $('mortgage-terms-close').onclick = () => dialog.close();
      form.onsubmit = async event => {
        event.preventDefault();
        const button = form.querySelector('button[type=submit]');
        button.disabled = true;
        status.textContent = 'Saving mortgage terms…';
        try {
          const terms = {};
          for (const field of form.elements) if (field.name) terms[field.name] = field.type === 'number' ? (field.value === '' ? null : Number(field.value)) : field.value;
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
