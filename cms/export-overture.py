"""Export addressable US laundry businesses from an Overture Places release as JSONL."""
import json
import re
import sys
import tempfile
import duckdb

release = sys.argv[1]
if not re.fullmatch(r"\d{4}-\d\d-\d\d\.\d+", release):
    raise SystemExit("Supply an Overture release ID.")
conn = duckdb.connect()
scratch = tempfile.TemporaryDirectory(prefix="laundry-overture-")
conn.execute("SET temp_directory=?", [scratch.name])
conn.execute("INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2'; SET threads=8; SET preserve_insertion_order=false;")
files = f"s3://overturemaps-us-west-2/release/{release}/theme=places/type=place/*.parquet"
query = conn.execute("""
    WITH candidates AS (
      SELECT id, names.primary AS name, phones[1] AS phone, websites[1] AS website,
        taxonomy.primary AS category, sources,
        list_filter(addresses,a->a.country='US' AND a.freeform IS NOT NULL
          AND a.locality IS NOT NULL AND a.region IS NOT NULL AND a.postcode IS NOT NULL)[1] AS address
      FROM read_parquet(?)
      WHERE bbox.ymin BETWEEN 17 AND 73
        AND (bbox.xmin BETWEEN -180 AND -64 OR bbox.xmin>=170)
        AND (operating_status IS NULL OR operating_status IN ('open','unknown'))
        AND (regexp_matches(lower(coalesce(taxonomy.primary,'')),
          'laundromat|coin_laundry|laundry_service|dry_cleaning|dry_cleaner|wash_and_fold')
          OR regexp_matches(lower(coalesce(names.primary,'')), '\\blaundromat\\b|\\bcoin laundry\\b'))
    )
    SELECT id,name,address.freeform,address.locality,address.region,address.postcode,address.country,
      phone,website,category,list_transform(sources,s->s.license) AS licenses
    FROM candidates WHERE address IS NOT NULL
""", [files])
while True:
    batch = query.fetchmany(1000)
    if not batch:
        break
    for id_, name, street, city, region, postal, country, phone, website, category, licenses in batch:
        yield_type = (category or "laundry_center").replace("_", " ")
        print(json.dumps(dict(source="Overture Places "+release, source_id=id_, observed=release.split('.')[0],
                              source_url="https://explore.overturemaps.org/places/"+id_,
                              name=name, street=street or "", city=city or "", region=region or "",
                              postal=postal or "", country=country, phone=phone, website=website,
                              services=[yield_type], licenses=licenses), ensure_ascii=False))
