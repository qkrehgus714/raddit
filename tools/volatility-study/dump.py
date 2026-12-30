"""서버에서 읽기 전용으로 질의 결과를 CSV(gzip)로 흘려보낸다. 서버에 파일을 남기지 않는다.

    ssh <server> "sudo nice -n 15 python3 - \"<SQL>\"" < dump.py > out.csv.gz
"""
import sqlite3,sys,csv,gzip,io
c=sqlite3.connect("file:/var/lib/raddit/dev/raddit.db?mode=ro",uri=True)
o=io.TextIOWrapper(gzip.GzipFile(fileobj=sys.stdout.buffer,mode='wb',compresslevel=4),encoding='utf-8',newline='')
w=csv.writer(o);r=c.execute(sys.argv[1]);w.writerow([d[0] for d in r.description])
for row in r:w.writerow(row)
o.close()
