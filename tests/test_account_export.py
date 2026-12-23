"""Personal balance exports keep unknown transfer-account history blank."""
import io
from pathlib import Path
import sys
import unittest
import zipfile

sys.path.insert(0,str(Path(__file__).parents[1]/'lib'))
from forecast_xlsx import write_xlsx


# Use an isolated synthetic forecast and verify the values in its generated workbook.
class AccountExport(unittest.TestCase):
    def test_missing_months_stay_blank(self):
        def row(id,label,kind,values):
            return {'id':id,'label':label,'kind':kind,'parent':None,'depth':0,'values':values}
        data={'version':1,'months':['2025-01','2025-02'],'as_of':'2025-02-20','year_end_month':12,
              'bank_provider':'monzo','rows':[row('opening','Opening cash','opening',[None,300]),
              row('a','Joint','closing',[100,125]),row('b','Personal','closing',[None,225]),
              row('total','Total closing cash','closing',[None,350])]}
        output=io.BytesIO()
        write_xlsx(data,output)
        with zipfile.ZipFile(output) as book:
            sheet=book.read('xl/worksheets/sheet1.xml').decode()
        self.assertIn('Monzo as at',sheet)
        self.assertIn('Total closing cash',sheet)
        self.assertRegex(sheet,r'<c r="C11" s="\d+"/>')
