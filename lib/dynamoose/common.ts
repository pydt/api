/* eslint-disable @typescript-eslint/no-explicit-any */
import { aws as dynamooseAws, Condition, model as dynamooseModel, Schema, Table } from 'dynamoose';
import { chunk } from 'lodash';
import { injectable, unmanaged } from 'inversify';
import { HttpResponseError } from '../../api/framework';
import { ModelType } from 'dynamoose/dist/General';
import { AnyItem } from 'dynamoose/dist/Item';
import type { AttributeValue, ScanCommandInput } from '@aws-sdk/client-dynamodb';
import { Query, Scan } from 'dynamoose/dist/ItemRetriever';
import { Config } from '../config';
import { traceAwsClient } from '../xray';

dynamooseAws.ddb.set(
  traceAwsClient(
    new dynamooseAws.ddb.DynamoDB({
      region: Config.region
    })
  )
);

Table.defaults.set({
  create: false,
  // By default dynamoose makes every new Lambda container wait (up to 180s) until the table and all of
  // its indexes are ACTIVE before running anything on it. While a GSI was being built on game-turn
  // (2026-11-18, ~02:13-02:36 UTC) that hung every turn submit until the 20s Lambda timeout. The tables
  // already exist, so skip the check; a query on an index that's still building fails fast instead.
  waitForActive: false
});

export interface IRepository<TKey, TEntity> {
  get(id: TKey, consistent?: boolean): Promise<TEntity>;
  getOrThrow404(gameId: TKey): Promise<TEntity>;
  delete(id: TKey): Promise<void>;
  batchGet(ids: TKey[], consistent?: boolean): Promise<TEntity[]>;
  batchDelete(entities: TEntity[]): Promise<void>;
  saveVersioned(model: TEntity): Promise<TEntity>;
}

export type PydtModelType<TEntity> = ModelType<AnyItem> & {
  saveVersioned: (model: TEntity) => Promise<TEntity>;
};

@injectable()
export abstract class BaseDynamooseRepository<TKey, TEntity> implements IRepository<TKey, TEntity> {
  private model: PydtModelType<TEntity>;
  private rawSchema: unknown;

  constructor(@unmanaged() name, @unmanaged() schema) {
    schema.version = {
      type: Number,
      default: 0
    };

    this.rawSchema = schema;

    const model = dynamooseModel(
      name,
      new Schema(schema, {
        timestamps: true
      })
    ) as any;

    model.saveVersioned = m => {
      if (!(m instanceof this.model)) {
        m = new this.model(m as any);
      }

      const oldVersion = m.version || 0;
      m.version = oldVersion + 1;

      return m.save({
        condition: new Condition()
          .parenthesis(new Condition('version').not().exists())
          .or()
          .parenthesis(new Condition('version').eq(oldVersion))
      });
    };

    this.model = model;
  }

  public async get(id: TKey, consistent?: boolean): Promise<TEntity> {
    return (await this.model.get(id as any, {
      consistent: !!consistent
    })) as TEntity;
  }

  async getOrThrow404(id: TKey) {
    const result = await this.get(id);

    if (!result) {
      throw new HttpResponseError(404, 'Not Found');
    }

    return result;
  }

  public async delete(id: TKey) {
    await this.model.delete(id as any);
  }

  public async batchGet(ids: TKey[], consistent?: boolean): Promise<TEntity[]> {
    const result = [];

    for (const idChunk of chunk(ids, 100)) {
      const results = await Promise.all(idChunk.map(id => this.get(id, consistent)));
      result.push(...results.filter(x => Boolean(x)));
    }

    return result;
  }

  public async batchDelete(entities: TEntity[]) {
    await this.model.batchDelete(entities as any);
  }

  public async saveVersioned(model: TEntity): Promise<TEntity> {
    const oldValues = {};

    for (const [key, value] of Object.entries(this.rawSchema)) {
      const pydtSet = (value as any).pydtSet;
      if (pydtSet) {
        oldValues[key] = model[key];
        model[key] = pydtSet(model[key]);
      }
    }

    const savedModel = await this.model.saveVersioned(model);

    for (const [key, value] of Object.entries(oldValues)) {
      model[key] = value;
      savedModel[key] = value;
    }

    // Make sure updated version is copied to the input model
    (model as any).version = (savedModel as any).version;

    return savedModel;
  }

  protected scan(column?: string) {
    return this.model.scan(column) as Scan<TEntity>;
  }

  protected query(column?: string) {
    return this.model.query(column) as Query<TEntity>;
  }

  // For big read-only lists. Dynamoose checks and converts every attribute of every item, which takes
  // much longer than the read itself; this only applies the schema's own conversions (dates and `get`).
  // The results are plain objects for display: don't save them back.
  private parseReadOnly(item: Record<string, AttributeValue>): TEntity {
    const values = dynamooseAws.converter().unmarshall(item);
    const result = {};

    for (const [key, value] of Object.entries(values)) {
      const definition = this.rawSchema[key];

      if (key === 'createdAt' || key === 'updatedAt' || (definition?.type || definition) === Date) {
        result[key] = new Date(value);
      } else if (definition) {
        result[key] = definition.get ? definition.get(value) : value;
      }
    }

    return result as TEntity;
  }

  // Scans in parallel segments, fetching only the given attributes
  protected async scanReadOnly(
    attributes: (keyof TEntity & string)[],
    params: Pick<ScanCommandInput, 'FilterExpression' | 'ExpressionAttributeValues'>,
    totalSegments = 4
  ): Promise<TEntity[]> {
    const scanSegment = async (segment: number) => {
      const items: Record<string, AttributeValue>[] = [];
      let lastKey: Record<string, AttributeValue> | undefined;

      do {
        const page = await dynamooseAws.ddb().scan({
          TableName: this.model.table().name,
          Segment: segment,
          TotalSegments: totalSegments,
          // Aliased, so attribute names can't clash with DynamoDB's reserved words
          ProjectionExpression: attributes.map(x => `#${x}`).join(', '),
          ExpressionAttributeNames: Object.fromEntries(attributes.map(x => [`#${x}`, x])),
          ExclusiveStartKey: lastKey,
          ...params
        });

        items.push(...(page.Items || []));
        lastKey = page.LastEvaluatedKey;
      } while (lastKey);

      return items;
    };

    const segments = await Promise.all(
      Array.from({ length: totalSegments }, (_, i) => scanSegment(i))
    );

    return segments.flat().map(x => this.parseReadOnly(x));
  }

  protected async batchGetReadOnly(ids: TKey[], keyName: string): Promise<TEntity[]> {
    const tableName = this.model.table().name;

    const getChunk = async (idChunk: TKey[]) => {
      const items: Record<string, AttributeValue>[] = [];
      let keys = idChunk.map(id => dynamooseAws.converter().marshall({ [keyName]: id }));

      // DynamoDB returns at most 16 MB per call, and hands back the keys it didn't get to
      for (let attempt = 0; keys.length; attempt++) {
        if (attempt > 0) {
          await new Promise(resolve => setTimeout(resolve, Math.min(50 * 2 ** attempt, 1000)));
        }

        const response = await dynamooseAws
          .ddb()
          .batchGetItem({ RequestItems: { [tableName]: { Keys: keys } } });

        items.push(...(response.Responses?.[tableName] || []));
        keys = (response.UnprocessedKeys?.[tableName]?.Keys || []) as typeof keys;
      }

      return items;
    };

    const chunks = await Promise.all(chunk(ids, 100).map(getChunk));

    return chunks.flat().map(x => this.parseReadOnly(x));
  }

  protected async getAllPaged(scanOrQuery): Promise<TEntity[]> {
    let result: TEntity[] = [];
    let lastResult: TEntity[] = [];

    do {
      const lastKey = (<any>lastResult).lastKey;

      if (lastKey) {
        lastResult = await scanOrQuery.startAt(lastKey).exec();
      } else {
        lastResult = await scanOrQuery.exec();
      }

      result = result.concat(lastResult);
    } while ((<any>lastResult).lastKey);

    return result;
  }
}
